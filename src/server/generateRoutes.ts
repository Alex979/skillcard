import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type {
  CardBrief,
  CardGenerator,
  CardMeta,
  DeckCardResult,
  GenerateResult,
  StageEvent,
} from "../shared/types";
import type { CardRegistry } from "./decks";
import { describeError, LlmError } from "./llm";
import { normalizeBrief } from "./generate";
import { noopTrace, startTrace, type TraceSpan } from "./telemetry";
import {
  buildAndCheckCard,
  checkCard,
  generateEffort,
  generateMaxTokens,
  generateModelId,
  implementCard,
  MAX_DECK_CARDS,
  metaFromBrief,
  planDeck,
  safeDeckId,
  saveCard,
  writeBrief,
} from "./generate";

/**
 * Card generation endpoints (SPEC §6), mounted at `/api/generate`.
 *
 * The long-running routes speak **SSE** rather than returning a single JSON
 * body: a card takes tens of seconds to write, and the user is entitled to see
 * which stage it is in. Every stream emits `stage` events, then exactly one
 * terminal event — `result` / `done` on success, `error` on failure. Failures
 * that happen before the stream opens (a bad body) are ordinary JSON errors
 * with a real status code.
 */

type Send = (event: string, data: unknown) => Promise<void>;

/** Serialized writer: concurrent deck workers must not interleave SSE frames. */
function sender(write: (frame: { event: string; data: string }) => Promise<void>): Send {
  let queue: Promise<void> = Promise.resolve();
  return (event, data) => {
    queue = queue.then(() => write({ event, data: JSON.stringify(data) }));
    return queue;
  };
}

const stage = (send: Send, event: StageEvent) => send("stage", event);

/**
 * Keep the connection alive across a long model call. A card takes tens of
 * seconds during which the stream would otherwise be silent, and both Bun's
 * `idleTimeout` and any proxy in front of it read silence as a dead socket.
 * `ping` is an ordinary named event the client ignores.
 */
async function withHeartbeat<T>(send: Send, run: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void send("ping", { t: Date.now() }), 10_000);
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

function asString(value: unknown, field: string, max = 8000): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new LlmError(400, "bad_request", `${field} must be a non-empty string`);
  }
  if (value.length > max) {
    throw new LlmError(413, "too_large", `${field} exceeds ${max} characters`);
  }
  return value.trim();
}

async function readJson(c: { req: { json: () => Promise<unknown> } }) {
  try {
    return (await c.req.json()) as Record<string, unknown>;
  } catch {
    throw new LlmError(400, "bad_request", "invalid JSON body");
  }
}

/** Model policy of the moment, recorded on every generation trace. */
function modelMetadata(): Record<string, unknown> {
  return {
    model: generateModelId(),
    effort: generateEffort(),
    maxTokens: generateMaxTokens(),
  };
}

function generatorFor(userPrompt: string, brief: CardBrief): CardGenerator {
  return {
    userPrompt,
    brief,
    model: generateModelId(),
    createdAt: new Date().toISOString(),
  };
}

/** A finished react card: `source` and `js` are guaranteed, not optional. */
type BuiltCard = GenerateResult & { source: string; js: string };

/**
 * Run the implementation stage and validation, with **one** automatic repair
 * attempt when validation fails (SPEC §6: "the error feeds one automatic fix
 * attempt, then surfaces to the user").
 *
 * Validation for a react card is the static checks *plus* a real compile, and
 * the compiler's complaint is written for the model — so a card that imports
 * something it may not, or does not parse, goes back through exactly the same
 * repair loop as a card that forgot to call `complete()`.
 */
async function implementAndCheck(opts: {
  brief: CardBrief;
  registry: CardRegistry;
  userPrompt: string;
  send?: Send;
  previousSource?: string;
  complaint?: string;
  trace?: TraceSpan;
}): Promise<BuiltCard> {
  const { brief, registry, send } = opts;
  const trace = opts.trace ?? noopTrace;
  const warnings: string[] = [];

  if (send) await stage(send, { stage: "implementation", status: "start" });
  let source = await implementCard({
    brief,
    registry,
    previousSource: opts.previousSource,
    complaint: opts.complaint,
    trace,
  });
  if (send) await stage(send, { stage: "implementation", status: "done" });

  if (send) await stage(send, { stage: "checks", status: "start" });
  const meta = metaFromBrief(brief, generatorFor(opts.userPrompt, brief));
  const checks = trace.child("static-checks", {
    input: { sourceChars: source.length, archetype: brief.archetype },
  });
  let { problems, compiled } = await buildAndCheckCard(meta, source);

  if (problems.length > 0) {
    const detail = problems.join("; ");
    warnings.push(`Repaired automatically: ${detail}`);
    if (send) await stage(send, { stage: "checks", status: "retry", detail });
    source = await implementCard({
      brief,
      registry,
      previousSource: source,
      complaint:
        "The card failed these automated checks. Fix every one of them and " +
        "change nothing else:\n- " +
        problems.join("\n- "),
      trace,
    });
    ({ problems, compiled } = await buildAndCheckCard(meta, source));
  }

  if (problems.length > 0 || !compiled) {
    const failure = new LlmError(
      422,
      "checks_failed",
      `The generated card still fails validation after one repair attempt: ${problems.join("; ")}`,
    );
    checks.fail(failure);
    checks.end({ output: { passed: false, problems, warnings } });
    throw failure;
  }

  checks.end({
    output: {
      passed: true,
      problems: [],
      warnings,
      repaired: warnings.length > 0,
      libs: compiled.libs,
      jsChars: compiled.js.length,
    },
  });

  if (send) await stage(send, { stage: "checks", status: "done" });
  return {
    brief,
    meta,
    format: "react",
    source,
    js: compiled.js,
    // Legacy field: the `result` event shape is frozen, and an html-format
    // client reads `html`. React cards have no document of their own.
    html: "",
    model: generateModelId(),
    warnings,
  };
}

export function createGenerateApi(registry: CardRegistry) {
  const api = new Hono();

  /**
   * `POST /api/generate` — journey 1. Body `{ deckId, prompt }`.
   *
   * Streams `stage` → `brief` → `stage` → `result`. Nothing is written to disk;
   * the client previews the card and calls `/keep` if it wants it.
   */
  api.post("/", async (c) => {
    let deckId: string;
    let userPrompt: string;
    try {
      const body = await readJson(c);
      deckId = safeDeckId(asString(body.deckId, "deckId", 200));
      userPrompt = asString(body.prompt, "prompt");
    } catch (err) {
      const { status, code, message } = describeError(err);
      return c.json({ error: code, message }, status as 400);
    }

    return streamSSE(c, async (sse) => {
      const send = sender((frame) => sse.writeSSE(frame));
      const trace = startTrace("generate-card", {
        input: { deckId, prompt: userPrompt },
        metadata: modelMetadata(),
      });
      try {
        await withHeartbeat(send, async () => {
          await stage(send, { stage: "brief", status: "start" });
          const brief = await writeBrief({ userPrompt, deckId, registry, trace });
          await stage(send, { stage: "brief", status: "done", detail: brief.title });
          await send("brief", { brief });

          const result = await implementAndCheck({
            brief,
            registry,
            userPrompt,
            send,
            trace,
          });
          await send("result", result);
          trace.end({
            output: {
              title: result.meta.title,
              archetype: result.meta.archetype,
              sourceChars: result.source.length,
              libs: result.meta.libs ?? [],
              warnings: result.warnings,
            },
          });
        });
      } catch (err) {
        const { code, message } = describeError(err);
        trace.fail(err);
        trace.end({ output: { error: code, message } });
        await send("error", { error: code, message });
      }
    });
  });

  /**
   * `POST /api/generate/fix` — body `{ brief, source, complaint }`.
   *
   * Re-runs **only** the implementation stage from the existing brief, with the
   * previous `card.tsx` and the complaint in context: same concept, repaired
   * execution. Regenerate (a fresh interpretation) is the client re-POSTing
   * `/api/generate` with the same prompt — that is the whole point of the split.
   *
   * `html` is still accepted in place of `source` so a client holding an older
   * preview can still ask for a fix; the model is told to write a react card
   * either way.
   */
  api.post("/fix", async (c) => {
    let brief: CardBrief;
    let previousSource: string;
    let complaint: string;
    try {
      const body = await readJson(c);
      brief = normalizeBrief(body.brief);
      previousSource = asString(
        body.source ?? body.html,
        "source",
        400_000,
      );
      complaint = asString(body.complaint, "complaint");
    } catch (err) {
      const { status, code, message } = describeError(err);
      return c.json({ error: code, message }, status as 400);
    }

    return streamSSE(c, async (sse) => {
      const send = sender((frame) => sse.writeSSE(frame));
      const trace = startTrace("fix-card", {
        input: {
          title: brief.title,
          complaint,
          previousSourceChars: previousSource.length,
        },
        metadata: modelMetadata(),
      });
      try {
        await withHeartbeat(send, async () => {
          await send("brief", { brief });
          const result = await implementAndCheck({
            brief,
            registry,
            userPrompt: complaint,
            send,
            previousSource,
            complaint,
            trace,
          });
          await send("result", result);
          trace.end({
            output: { sourceChars: result.source.length, warnings: result.warnings },
          });
        });
      } catch (err) {
        const { code, message } = describeError(err);
        trace.fail(err);
        trace.end({ output: { error: code, message } });
        await send("error", { error: code, message });
      }
    });
  });

  /**
   * `POST /api/generate/keep` — body `{ deckId, brief, meta, source, userPrompt }`.
   *
   * The commit point of journey 1: re-runs validation server-side (the client
   * is never trusted to have run it), writes the card package, creates the deck
   * if it is new, reindexes, and returns the saved card.
   *
   * The client sends **source, not the bundle**: `card.js` is recompiled here
   * from the `card.tsx` being kept, so what is written to disk is provably the
   * build of what was checked. A body carrying `html` instead is taken as a
   * legacy `format: "html"` card and validated the old way.
   *
   * `meta` is rebuilt from the brief rather than taken from the request, so what
   * lands on disk always conforms to §2.1 regardless of what the client sent;
   * only the previewed id is carried over.
   */
  api.post("/keep", async (c) => {
    try {
      const body = await readJson(c);
      const deckId = safeDeckId(asString(body.deckId, "deckId", 200));
      const brief = normalizeBrief(body.brief);
      const userPrompt = asString(body.userPrompt, "userPrompt");
      const isReact = typeof body.source === "string";
      const cardBody = asString(
        isReact ? body.source : body.html,
        isReact ? "source" : "html",
        400_000,
      );

      const meta = metaFromBrief(brief, generatorFor(userPrompt, brief));
      if (!isReact) delete meta.format;
      const previewed = (body.meta ?? {}) as Partial<CardMeta>;
      if (
        typeof previewed.id === "string" &&
        /^[A-Za-z0-9_-]{3,64}$/.test(previewed.id) &&
        !registry.get(previewed.id)
      ) {
        meta.id = previewed.id;
      }

      const built = isReact
        ? await buildAndCheckCard(meta, cardBody)
        : { problems: checkCard(meta, cardBody), compiled: null };
      if (built.problems.length > 0) {
        throw new LlmError(
          422,
          "checks_failed",
          `Refusing to save: ${built.problems.join("; ")}`,
        );
      }

      const saved = isReact
        ? saveCard({ deckId, meta, source: cardBody, js: built.compiled!.js })
        : saveCard({ deckId, meta, html: cardBody });
      registry.refresh();
      console.log(`[skillcard] saved generated card ${saved.path}`);

      return c.json({ ok: true, ...saved, meta });
    } catch (err) {
      const { status, code, message } = describeError(err);
      return c.json({ error: code, message }, status as 400);
    }
  });

  /**
   * `POST /api/generate/deck` — journey 2. Body `{ prompt, deckId? }`.
   *
   * The orchestrator turns the goal into a deck plan (capped at
   * {@link MAX_DECK_CARDS}); each brief then runs the single-card
   * implementation stage, is statically checked, and is auto-saved — no serial
   * previews. A card that fails is recorded and the build continues; the
   * failures are reported in the final `done` event and repaired later through
   * the per-card Fix affordance.
   */
  api.post("/deck", async (c) => {
    let userPrompt: string;
    let requestedDeckId: string | undefined;
    try {
      const body = await readJson(c);
      userPrompt = asString(body.prompt, "prompt");
      requestedDeckId =
        typeof body.deckId === "string" && body.deckId.trim()
          ? safeDeckId(body.deckId)
          : undefined;
    } catch (err) {
      const { status, code, message } = describeError(err);
      return c.json({ error: code, message }, status as 400);
    }

    return streamSSE(c, async (sse) => {
      const send = sender((frame) => sse.writeSSE(frame));
      const trace = startTrace("generate-deck", {
        input: { prompt: userPrompt, deckId: requestedDeckId ?? null },
        metadata: modelMetadata(),
      });
      try {
        await withHeartbeat(send, async () => {
          await stage(send, { stage: "brief", status: "start" });
          const plan = await planDeck({
            userPrompt,
            deckId: requestedDeckId,
            trace,
          });
          await stage(send, {
            stage: "brief",
            status: "done",
            detail: `${plan.cards.length} card(s)`,
          });
          await send("plan", plan);

          const results: DeckCardResult[] = [];

          await mapPool(plan.cards, 3, async (brief, index) => {
            await send("card", { index, title: brief.title, status: "start" });
            // One span per card, so a ten-card build reads as ten branches
            // rather than ten interleaved generations.
            const cardSpan = trace.child(`card ${index + 1}: ${brief.title}`, {
              input: { brief },
            });
            try {
              const built = await implementAndCheck({
                brief,
                registry,
                userPrompt,
                trace: cardSpan,
              });
              const saved = saveCard({
                deckId: plan.deckId,
                meta: built.meta,
                source: built.source,
                js: built.js,
              });
              const done: DeckCardResult = {
                index,
                title: brief.title,
                status: "ok",
                cardId: saved.cardId,
              };
              results.push(done);
              cardSpan.end({ output: done });
              await send("card", done);
            } catch (err) {
              const { message } = describeError(err);
              const failed: DeckCardResult = {
                index,
                title: brief.title,
                status: "failed",
                error: message,
              };
              results.push(failed);
              cardSpan.fail(err);
              cardSpan.end({ output: failed });
              await send("card", failed);
            }
          });

          registry.refresh();
          results.sort((a, b) => a.index - b.index);
          const summary = {
            deckId: plan.deckId,
            saved: results.filter((r) => r.status === "ok").length,
            failed: results.filter((r) => r.status === "failed").length,
            results,
          };
          await send("done", summary);
          trace.end({ output: summary });
        });
      } catch (err) {
        const { code, message } = describeError(err);
        trace.fail(err);
        trace.end({ output: { error: code, message } });
        await send("error", { error: code, message });
      }
    });
  });

  return api;
}

/**
 * Bounded-concurrency map. Deck builds run a few cards at a time — serial
 * builds of ten cards take long enough that the user gives up, and unbounded
 * parallelism just trades that for a rate limit.
 */
async function mapPool<T>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        await run(items[index]!, index);
      }
    },
  );
  await Promise.all(workers);
}
