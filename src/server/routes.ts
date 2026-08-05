import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Database } from "bun:sqlite";
import type {
  CardSummary,
  DeckSummary,
  Grade,
  QueueItem,
  QueueMode,
  ResetResponse,
  ReviewRequest,
  ReviewResponse,
} from "../shared/types";
import { GRADES } from "../shared/types";
import type { CardRegistry, IndexedCard } from "./decks";
import { applyReview, getState, isDue, queueSortKey } from "./scheduler";
import {
  describeError,
  getClient,
  gradeAnswer,
  LlmError,
  modelId,
  parseLlmBody,
} from "./llm";
import { createGenerateApi } from "./generateRoutes";
import { noopTrace, startTrace, usageDetails } from "./telemetry";

function summarize(
  db: Database,
  card: IndexedCard,
  now: Date,
): CardSummary {
  const state = getState(db, card.id);
  return {
    id: card.id,
    deckId: card.deckId,
    meta: card.meta,
    dueAt: state?.due_at ?? null,
    lastReviewAt: state?.last_review_at ?? null,
    due: isDue(card.meta, state, now),
  };
}

export function createApi(db: Database, registry: CardRegistry) {
  const api = new Hono();

  // Card generation (SPEC §6): /generate, /generate/fix, /generate/keep,
  // /generate/deck. Kept in its own module — it is a pipeline, not a route.
  api.route("/generate", createGenerateApi(registry));

  /**
   * `POST /api/llm` — streaming LLM proxy (SPEC §3.6).
   *
   * Body: `{ messages, system?, maxTokens? }`. The server chooses the model
   * (`SKILLCARD_MODEL`, default `claude-sonnet-5`) and caps `max_tokens`; a
   * card's `maxTokens` is a request, not an instruction.
   *
   * Transport is **SSE** (`text/event-stream`) with three named events:
   *   event: chunk  data: { "text": "..." }     — one per text delta
   *   event: done   data: { "stopReason", "usage", "model" }
   *   event: error  data: { "error", "message" } — mid-stream failure
   *
   * Failures that happen *before* the upstream response starts (bad body,
   * missing key, auth error, rate limit) are returned as ordinary JSON HTTP
   * errors with a real status code — `messages.create({stream:true})` is
   * awaited here, so it rejects before a single SSE byte is written. Only a
   * failure after the stream is open becomes an `error` event.
   */
  api.post("/llm", async (c) => {
    let stream;
    let trace = noopTrace;
    let generation = noopTrace;
    try {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        throw new LlmError(400, "bad_request", "invalid JSON body");
      }
      const body = parseLlmBody(raw);

      // `requestId` / `cardId` are the card's own correlation keys. The bridge
      // does not have to send them and the proxy does not require them — they
      // are read opportunistically so a trace can be tied back to a card.
      const hints = (raw ?? {}) as { requestId?: unknown; cardId?: unknown };
      trace = startTrace("llm-proxy", {
        input: body.messages,
        metadata: {
          model: modelId(),
          maxTokens: body.maxTokens,
          ...(typeof hints.requestId === "string"
            ? { requestId: hints.requestId }
            : {}),
          ...(typeof hints.cardId === "string" ? { cardId: hints.cardId } : {}),
        },
      });
      generation = trace.generation("llm-stream", {
        model: modelId(),
        input: { system: body.system, messages: body.messages },
        modelParameters: { maxTokens: body.maxTokens },
      });

      stream = await getClient().messages.create({
        model: modelId(),
        max_tokens: body.maxTokens,
        ...(body.system ? { system: body.system } : {}),
        messages: body.messages,
        stream: true,
      });
    } catch (err) {
      const { status, code, message } = describeError(err);
      generation.fail(err);
      generation.end();
      trace.fail(err);
      trace.end({ output: { error: code, message } });
      return c.json({ error: code, message }, status as 400);
    }

    return streamSSE(c, async (sse) => {
      // Reassembled from the deltas for the trace only — the bytes going to the
      // card are still forwarded chunk by chunk, untouched.
      let text = "";
      try {
        let stopReason: string | null = null;
        let usage: unknown = null;
        let inputTokens = 0;
        for await (const event of stream) {
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          ) {
            text += event.delta.text;
            await sse.writeSSE({
              event: "chunk",
              data: JSON.stringify({ text: event.delta.text }),
            });
          } else if (event.type === "message_start") {
            inputTokens = event.message.usage?.input_tokens ?? 0;
          } else if (event.type === "message_delta") {
            stopReason = event.delta.stop_reason ?? stopReason;
            usage = event.usage ?? usage;
          }
        }
        await sse.writeSSE({
          event: "done",
          data: JSON.stringify({ model: modelId(), stopReason, usage }),
        });

        // `message_start` carries the input tokens, `message_delta` the output
        // ones; neither event has both.
        const merged = { input_tokens: inputTokens, ...(usage as object) };
        generation.end({
          output: text,
          usageDetails: usageDetails(merged),
          metadata: { stopReason },
        });
        trace.end({ output: { chars: text.length, stopReason } });
      } catch (err) {
        const { code, message } = describeError(err);
        generation.fail(err);
        generation.end({ output: text });
        trace.fail(err);
        trace.end({ output: { error: code, message } });
        await sse.writeSSE({
          event: "error",
          data: JSON.stringify({ error: code, message }),
        });
      }
    });
  });

  /**
   * `POST /api/grade` — the `grade` host service (SPEC §3.6).
   *
   * Body `{ cardId, answer }`. The rubric is read server-side from the card's
   * `meta.json` (never trusted from the client), wrapped in the standard
   * grading prompt, and answered through a constrained JSON schema so the
   * `{ verdict, feedback }` shape is guaranteed rather than parsed out of
   * prose. `grading.enrich` adds "say what the answer missed" to the prompt.
   */
  api.post("/grade", async (c) => {
    let trace = noopTrace;
    try {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        throw new LlmError(400, "bad_request", "invalid JSON body");
      }

      const body = (raw ?? {}) as { cardId?: unknown; answer?: unknown };
      if (typeof body.cardId !== "string" || body.cardId.length === 0) {
        throw new LlmError(400, "bad_request", "cardId must be a non-empty string");
      }
      if (typeof body.answer !== "string") {
        throw new LlmError(400, "bad_request", "answer must be a string");
      }
      const answer = body.answer.trim();
      if (answer.length === 0) {
        throw new LlmError(400, "bad_request", "answer must not be empty");
      }
      if (answer.length > 20000) {
        throw new LlmError(413, "answer_too_large", "answer exceeds 20000 characters");
      }

      const card = registry.get(body.cardId);
      if (!card) throw new LlmError(404, "not_found", `unknown card "${body.cardId}"`);

      const rubric = card.meta.grading?.rubric;
      if (typeof rubric !== "string" || rubric.trim().length === 0) {
        throw new LlmError(
          400,
          "no_rubric",
          `card "${card.id}" has no grading.rubric in meta.json, so it cannot be graded`,
        );
      }

      trace = startTrace("grade", {
        input: { cardId: card.id, answerChars: answer.length },
        metadata: {
          model: modelId(),
          archetype: card.meta.archetype,
          enrich: card.meta.grading?.enrich === true,
        },
      });

      const result = await gradeAnswer({
        rubric,
        enrich: card.meta.grading?.enrich === true,
        answer,
        title: card.meta.title,
        trace,
      });

      trace.end({ output: { verdict: result.verdict, feedback: result.feedback } });
      return c.json({ ...result, cardId: card.id, model: modelId() });
    } catch (err) {
      const { status, code, message } = describeError(err);
      trace.fail(err);
      trace.end({ output: { error: code, message } });
      return c.json({ error: code, message }, status as 400);
    }
  });

  api.get("/decks", (c) => {
    const now = new Date();
    const decks: DeckSummary[] = registry.deckIds().map((deckId) => {
      const cards = registry
        .all()
        .filter((card) => card.deckId === deckId)
        .map((card) => summarize(db, card, now))
        .sort((a, b) => a.meta.title.localeCompare(b.meta.title));
      return {
        id: deckId,
        cardCount: cards.length,
        dueCount: cards.filter((card) => card.due).length,
        cards,
      };
    });
    return c.json({ decks, errors: registry.errors });
  });

  /**
   * `mode=practice` queues every schedulable card in the deck regardless of due
   * date, so a deck with nothing due can still be drilled. Completions in that
   * session are logged as practice reviews and leave scheduler state alone
   * (SPEC §5); `adhoc` cards stay out of both queues (SPEC §4) and are launched
   * one at a time from the deck browser.
   */
  api.get("/queue", (c) => {
    const deck = c.req.query("deck");
    const mode: QueueMode =
      c.req.query("mode") === "practice" ? "practice" : "review";
    const now = new Date();
    const items: QueueItem[] = registry
      .all()
      .filter((card) => (deck ? card.deckId === deck : true))
      .map((card) => ({ card, state: getState(db, card.id) }))
      .filter(({ card, state }) =>
        mode === "practice"
          ? card.meta.scheduling !== "adhoc"
          : isDue(card.meta, state, now),
      )
      .sort((a, b) => {
        const ka = queueSortKey(a.card.meta, a.state);
        const kb = queueSortKey(b.card.meta, b.state);
        return ka[0] - kb[0] || ka[1] - kb[1];
      })
      .map(({ card }) => ({
        ...summarize(db, card, now),
        html: registry.html(card.id),
      }));
    return c.json({ deck: deck ?? null, mode, count: items.length, items });
  });

  api.get("/cards/:id", (c) => {
    const id = c.req.param("id");
    const card = registry.get(id);
    if (!card) return c.json({ error: "not_found" }, 404);
    const item: QueueItem = {
      ...summarize(db, card, new Date()),
      html: registry.html(id),
    };
    return c.json(item);
  });

  /**
   * `POST /api/reviews` — log one completed card session.
   *
   * `practice: true` (SPEC §5) is the free-roam path: the review row is written
   * and flagged, but `applyReview` is skipped entirely, so stability,
   * difficulty and due date are exactly what they were before. A grade is
   * therefore optional even for `srs` cards in practice — there is no scheduler
   * to feed. Review mode is unchanged: grade → FSRS update → advance.
   */
  api.post("/reviews", async (c) => {
    let body: ReviewRequest;
    try {
      body = (await c.req.json()) as ReviewRequest;
    } catch {
      return c.json({ error: "bad_request", message: "invalid JSON" }, 400);
    }

    const card = registry.get(body?.cardId ?? "");
    if (!card) return c.json({ error: "not_found", message: "unknown cardId" }, 404);

    const practice = body.practice === true;
    const grade = body.outcome?.grade;
    if (grade !== undefined && !GRADES.includes(grade)) {
      return c.json(
        { error: "bad_request", message: `grade must be one of ${GRADES.join("|")}` },
        400,
      );
    }
    if (!practice && card.meta.scheduling === "srs" && grade === undefined) {
      return c.json(
        { error: "bad_request", message: "srs cards require outcome.grade" },
        400,
      );
    }

    const now = new Date();
    const reviewId = crypto.randomUUID();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO reviews
           (id, card_id, session_id, started_at, completed_at, grade, detail,
            data_json, practice)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        reviewId,
        card.id,
        body.sessionId ?? null,
        body.startedAt ?? now.toISOString(),
        body.completedAt ?? now.toISOString(),
        grade ?? null,
        body.outcome?.detail ?? null,
        body.outcome?.data === undefined ? null : JSON.stringify(body.outcome.data),
        practice ? 1 : 0,
      );
      if (!practice) applyReview(db, card.meta, grade as Grade | undefined, now);
    })();

    const state = getState(db, card.id);
    const res: ReviewResponse = {
      ok: true,
      reviewId,
      practice,
      state: {
        cardId: card.id,
        dueAt: state?.due_at ?? null,
        lastReviewAt: state?.last_review_at ?? null,
        stability: state?.stability ?? null,
        difficulty: state?.difficulty ?? null,
      },
    };
    return c.json(res);
  });

  /**
   * Wipe scheduler state and review history for one deck, putting every card
   * back to "new". Card files on disk are never touched. Whole-deck scope only
   * in v0; a `deck` query param is required so this can't nuke everything by
   * accident.
   */
  api.post("/dev/reset", (c) => {
    const deck = c.req.query("deck");
    if (!deck) {
      return c.json(
        { error: "bad_request", message: "deck query param is required" },
        400,
      );
    }

    const ids = registry
      .all()
      .filter((card) => card.deckId === deck)
      .map((card) => card.id);

    if (ids.length === 0) {
      return c.json(
        { error: "not_found", message: `unknown deck "${deck}"` },
        404,
      );
    }

    const placeholders = ids.map(() => "?").join(",");
    let clearedReviews = 0;
    let clearedState = 0;

    db.transaction(() => {
      clearedReviews = db
        .prepare(`DELETE FROM reviews WHERE card_id IN (${placeholders})`)
        .run(...ids).changes;
      clearedState = db
        .prepare(`DELETE FROM card_state WHERE card_id IN (${placeholders})`)
        .run(...ids).changes;
    })();

    const res: ResetResponse = {
      ok: true,
      deck,
      cards: ids.length,
      clearedState,
      clearedReviews,
    };
    return c.json(res);
  });

  return api;
}
