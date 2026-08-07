import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  streamText,
  type LanguageModel,
  type ModelMessage,
  type TextStreamPart,
  type ToolSet,
} from "ai";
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
  getModel,
  gradeAnswer,
  LlmError,
  modelId,
  parseLlmBody,
  stopReasonOf,
  toModelMessages,
  wireUsage,
} from "./llm";
import { createGenerateApi } from "./generateRoutes";
import { mapPool } from "./pool";
import { noopTrace, startTrace, usageDetails } from "./telemetry";

/**
 * Start the upstream streaming call and pull parts until it is demonstrably
 * producing output — or has failed. The AI SDK reports a failed model call as
 * an `error` part rather than a rejected promise, and it enqueues a synthetic
 * `start` part before the request is even made; `start-step` is the first part
 * that only exists once the upstream response has begun.
 *
 * Everything pulled here is handed back so the caller can replay it, which is
 * what keeps a pre-stream failure an ordinary HTTP error instead of an SSE
 * `error` event nobody can see the status of.
 */
async function primeStream(options: {
  model: LanguageModel;
  maxOutputTokens: number;
  instructions?: string;
  messages: ModelMessage[];
}) {
  const result = streamText({
    ...options,
    // The SDK's default error handler dumps the whole error to stderr. We
    // re-throw the `error` part below and report it properly; the dump is noise.
    onError: () => {},
  });
  // `result.stream` tees on every access — take the iterator exactly once.
  const parts = result.stream[Symbol.asyncIterator]();
  const buffered: TextStreamPart<ToolSet>[] = [];
  let ended = false;

  for (;;) {
    const next = await parts.next();
    if (next.done) {
      ended = true;
      break;
    }
    if (next.value.type === "error") throw next.value.error;
    buffered.push(next.value);
    if (next.value.type === "start-step" || next.value.type === "text-delta") {
      break;
    }
  }

  return { parts, buffered, ended };
}

/**
 * The body a card is delivered with (SPEC §2.1). `format: "react"` ships the
 * bundle the registry compiles from `card.tsx`, and everything else ships the
 * `card.html` document, exactly as before.
 *
 * `meta.libs` is overridden from the compile rather than trusted from disk: the
 * compiler is the only thing that knows which allowlisted libraries a module
 * actually imports, and the host injects vendor chunks from that field, so a
 * hand-edit that adds `three` has to be reflected here or the card boots
 * without the library it just started importing.
 */
async function cardBody(
  registry: CardRegistry,
  card: IndexedCard,
): Promise<Pick<QueueItem, "html" | "js" | "meta">> {
  if (card.meta.format === "react") {
    const { js, libs } = await registry.bundle(card.id);
    const meta = { ...card.meta };
    if (libs.length > 0) meta.libs = libs;
    else delete meta.libs;
    return { js, meta };
  }
  return { html: registry.html(card.id), meta: card.meta };
}

/** How many cards the queue compiles at a time. */
const QUEUE_BUILD_CONCURRENCY = 4;

function summarize(db: Database, card: IndexedCard, now: Date): CardSummary {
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

/**
 * When the earliest card that is *not* due yet comes due, ISO — the shelf's
 * "nothing due until tomorrow" marginalia. Pure arithmetic over the state
 * already read for the card summaries: no extra queries, so it is free.
 */
function nextDue(cards: CardSummary[]): string | undefined {
  let soonest: number | undefined;
  let iso: string | undefined;
  for (const card of cards) {
    if (card.due || !card.dueAt || card.meta.scheduling === "adhoc") continue;
    const at = new Date(card.dueAt).getTime();
    if (Number.isNaN(at)) continue;
    if (soonest === undefined || at < soonest) {
      soonest = at;
      iso = card.dueAt;
    }
  }
  return iso;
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
   * errors with a real status code — the upstream stream is primed here, so it
   * fails before a single SSE byte is written. Only a failure after the stream
   * is open becomes an `error` event.
   */
  api.post("/llm", async (c) => {
    let primed: Awaited<ReturnType<typeof primeStream>>;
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

      // Opens the ambient OTel context just long enough for the AI SDK to
      // create its own spans under this observation; see TraceSpan.activate.
      primed = await generation.activate(() =>
        primeStream({
          model: getModel(),
          maxOutputTokens: body.maxTokens,
          ...(body.system ? { instructions: body.system } : {}),
          messages: toModelMessages(body.messages),
        }),
      );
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
        let usage: Parameters<typeof wireUsage>[0];

        const handle = async (part: TextStreamPart<ToolSet>) => {
          if (part.type === "error") throw part.error;
          if (part.type === "text-delta") {
            text += part.text;
            await sse.writeSSE({
              event: "chunk",
              data: JSON.stringify({ text: part.text }),
            });
          } else if (part.type === "finish-step") {
            stopReason = stopReasonOf(part.finishReason, part.rawFinishReason);
            usage = part.usage;
          } else if (part.type === "finish") {
            stopReason = stopReasonOf(part.finishReason, part.rawFinishReason);
            usage ??= part.totalUsage;
          }
        };

        // Whatever priming already pulled off the stream, then the rest of it.
        for (const part of primed.buffered) await handle(part);
        while (!primed.ended) {
          const next = await primed.parts.next();
          if (next.done) break;
          await handle(next.value);
        }

        await sse.writeSSE({
          event: "done",
          data: JSON.stringify({
            model: modelId(),
            stopReason,
            usage: wireUsage(usage),
          }),
        });

        generation.end({
          output: text,
          usageDetails: usageDetails(usage),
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
        throw new LlmError(
          400,
          "bad_request",
          "cardId must be a non-empty string",
        );
      }
      if (typeof body.answer !== "string") {
        throw new LlmError(400, "bad_request", "answer must be a string");
      }
      const answer = body.answer.trim();
      if (answer.length === 0) {
        throw new LlmError(400, "bad_request", "answer must not be empty");
      }
      if (answer.length > 20000) {
        throw new LlmError(
          413,
          "answer_too_large",
          "answer exceeds 20000 characters",
        );
      }

      const card = registry.get(body.cardId);
      if (!card)
        throw new LlmError(404, "not_found", `unknown card "${body.cardId}"`);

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

      trace.end({
        output: { verdict: result.verdict, feedback: result.feedback },
      });
      return c.json({ ...result, cardId: card.id, model: modelId() });
    } catch (err) {
      const { status, code, message } = describeError(err);
      trace.fail(err);
      trace.end({ output: { error: code, message } });
      return c.json({ error: code, message }, status as 400);
    }
  });

  // Decks are ordered by the title the library actually prints, not by the
  // directory name behind it.
  api.get("/decks", (c) => {
    const now = new Date();
    const decks: DeckSummary[] = registry
      .deckIds()
      .map((deckId) => {
        const cards = registry
          .all()
          .filter((card) => card.deckId === deckId)
          .map((card) => summarize(db, card, now))
          .sort((a, b) => a.meta.title.localeCompare(b.meta.title));
        const meta = registry.deckMeta(deckId);
        const next = nextDue(cards);
        return {
          id: deckId,
          title: meta.title,
          ...(meta.description ? { description: meta.description } : {}),
          cardCount: cards.length,
          dueCount: cards.filter((card) => card.due).length,
          ...(next ? { nextDue: next } : {}),
          cards,
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
    return c.json({ decks, errors: registry.errors });
  });

  /**
   * `mode=practice` queues every schedulable card in the deck regardless of due
   * date, so a deck with nothing due can still be drilled. Completions in that
   * session are logged as practice reviews and leave scheduler state alone
   * (SPEC §5); `adhoc` cards stay out of both queues (SPEC §4) and are launched
   * one at a time from the deck browser.
   */
  api.get("/queue", async (c) => {
    const deck = c.req.query("deck");
    const mode: QueueMode =
      c.req.query("mode") === "practice" ? "practice" : "review";
    const now = new Date();
    const queued = registry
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
      });

    // One card that will not compile must not take the whole queue with it: it
    // is queued without a body but *with* `error`, which the host renders as a
    // banner over a skip control. An item without a body must always carry one
    // — a bodyless, errorless item mounts as a blank frame that never signals
    // ready, which dead-ends the session with nothing to click.
    const items: QueueItem[] = await mapPool(
      queued,
      QUEUE_BUILD_CONCURRENCY,
      async ({ card }) => {
        const summary = summarize(db, card, now);
        try {
          return { ...summary, ...(await cardBody(registry, card)) };
        } catch (err) {
          const message = (err as Error).message;
          console.error(`[skillcard] could not build ${card.path}: ${message}`);
          return {
            ...summary,
            error: `This card could not be loaded: ${message}`,
          };
        }
      },
    );
    return c.json({ deck: deck ?? null, mode, count: items.length, items });
  });

  api.get("/cards/:id", async (c) => {
    const id = c.req.param("id");
    const card = registry.get(id);
    if (!card) return c.json({ error: "not_found" }, 404);
    try {
      const item: QueueItem = {
        ...summarize(db, card, new Date()),
        ...(await cardBody(registry, card)),
      };
      return c.json(item);
    } catch (err) {
      return c.json(
        { error: "card_build_failed", message: (err as Error).message },
        500,
      );
    }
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
    if (!card)
      return c.json({ error: "not_found", message: "unknown cardId" }, 404);

    const practice = body.practice === true;
    const grade = body.outcome?.grade;
    if (grade !== undefined && !GRADES.includes(grade)) {
      return c.json(
        {
          error: "bad_request",
          message: `grade must be one of ${GRADES.join("|")}`,
        },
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
        body.outcome?.data === undefined
          ? null
          : JSON.stringify(body.outcome.data),
        practice ? 1 : 0,
      );
      if (!practice)
        applyReview(db, card.meta, grade as Grade | undefined, now);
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
