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
import { writeDeckMeta } from "./decks";
import { describeError, LlmError } from "./llm";
import { normalizeBrief } from "./generate";
import { mapPool } from "./pool";
import { noopTrace, startTrace, type TraceSpan } from "./telemetry";
import {
  buildAndCheckCard,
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
function sender(
  write: (frame: { event: string; data: string }) => Promise<void>,
): Send {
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
    throw new LlmError(
      400,
      "bad_request",
      `${field} must be a non-empty string`,
    );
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

/** Words whose trailing period ends a word, not a sentence. */
const ABBREVIATIONS = new Set([
  "e.g",
  "i.e",
  "etc",
  "vs",
  "cf",
  "al",
  "approx",
  "dr",
  "mr",
  "mrs",
  "ms",
  "prof",
  "sr",
  "jr",
  "st",
  "fig",
  "no",
  "vol",
  "ch",
]);

/** Whether the `.`/`!`/`?` at `at` is a real sentence boundary. */
function endsSentence(text: string, at: number): boolean {
  if (text[at] !== ".") return true;
  const word = text.slice(0, at).match(/[A-Za-z.]+$/)?.[0] ?? "";
  // A lone letter is an initial ("J. Knuth"), not a one-letter sentence.
  if (word.length <= 1) return false;
  return !ABBREVIATIONS.has(word.toLowerCase().replace(/^\.+/, ""));
}

/**
 * The deck's one-line description, taken from the orchestrator's rationale.
 *
 * The rationale is two or three sentences on how the deck is structured; the
 * library shows a single line of marginalia under a title, so only the first
 * sentence is kept — and only if it is short enough to read as a subtitle
 * rather than a paragraph.
 *
 * The cut is abbreviation-aware because the model writes like a person: a plain
 * "up to the first period" rule turns "Cards 1-3 cover vectors, e.g. dot
 * products." into "Cards 1-3 cover vectors, e.g.", and `deck.json` is written
 * once and never rewritten, so that truncation would be permanent.
 */
export function deckDescription(rationale: string): string | undefined {
  const text = rationale.trim();
  let line = text;
  for (const match of text.matchAll(/[.!?](?=\s|$)/g)) {
    if (endsSentence(text, match.index)) {
      line = text.slice(0, match.index + 1);
      break;
    }
  }
  line = line.trim();
  return line.length > 0 && line.length <= 200 ? line : undefined;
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
    source,
    js: compiled.js,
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
          const brief = await writeBrief({
            userPrompt,
            deckId,
            registry,
            trace,
          });
          await stage(send, {
            stage: "brief",
            status: "done",
            detail: brief.title,
          });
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
   */
  api.post("/fix", async (c) => {
    let brief: CardBrief;
    let previousSource: string;
    let complaint: string;
    try {
      const body = await readJson(c);
      brief = normalizeBrief(body.brief);
      previousSource = asString(body.source, "source", 400_000);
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
            output: {
              sourceChars: result.source.length,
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
   * `POST /api/generate/keep` — body `{ deckId, brief, meta, source, userPrompt }`.
   *
   * The commit point of journey 1: re-runs validation server-side (the client
   * is never trusted to have run it), writes the card package, creates the deck
   * if it is new, indexes the one new card, and returns it.
   *
   * The client sends **source, not the bundle**: the `card.tsx` being kept is
   * recompiled here, so the card that lands on disk is provably the one that
   * was checked rather than whatever the preview claimed to be showing.
   *
   * React only, because that is the only thing generation produces — `source`
   * is required and there is no other body this route understands. Legacy
   * `format: "html"` cards are hand-authored and served straight from disk;
   * they never came through here.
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
      const source = asString(body.source, "source", 400_000);

      const meta = metaFromBrief(brief, generatorFor(userPrompt, brief));
      const previewed = (body.meta ?? {}) as Partial<CardMeta>;
      if (
        typeof previewed.id === "string" &&
        /^[A-Za-z0-9_-]{3,64}$/.test(previewed.id) &&
        !registry.get(previewed.id)
      ) {
        meta.id = previewed.id;
      }

      const built = await buildAndCheckCard(meta, source);
      if (built.problems.length > 0 || !built.compiled) {
        throw new LlmError(
          422,
          "checks_failed",
          `Refusing to save: ${built.problems.join("; ")}`,
        );
      }

      const saved = saveCard({ deckId, meta, source, js: built.compiled.js });
      // One card was written, so exactly one card is indexed: a full `refresh()`
      // here would re-read and re-validate every meta.json in the tree
      // synchronously to learn something already known.
      registry.registerCard(saved.deckId, saved.path);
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

          // Name the deck on disk, once it demonstrably *is* one. `deck.json`
          // is what the library reads its title from, and it is never written
          // over an existing file — a title edited by hand outranks this.
          if (results.some((r) => r.status === "ok")) {
            const description = deckDescription(plan.rationale);
            writeDeckMeta(registry.decksDir, plan.deckId, {
              title: plan.deckTitle,
              ...(description ? { description } : {}),
            });
          }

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
