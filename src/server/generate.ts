import {
  APICallError,
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  stepCountIs,
  streamText,
  tool,
  type FinishReason,
  type JSONSchema7,
  type LanguageModelUsage,
  type ToolSet,
} from "ai";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Archetype,
  CardBrief,
  CardFormat,
  CardGenerator,
  CardMeta,
  DeckPlan,
  Scheduling,
} from "../shared/types";
import { PATHS } from "./paths";
import {
  anthropicProviderOptions,
  getModel,
  hitTokenCap,
  LlmError,
  stopReasonOf,
} from "./llm";
import { loadPrompt, renderComponentCatalogue, viewKitSource } from "./prompts";
import { validateMeta, type CardRegistry, type IndexedCard } from "./decks";
import { CardCompileError, compileCard, type CompiledCard } from "./cardBuild";
import { noopTrace, usageDetails, type TraceSpan } from "./telemetry";

/**
 * The two-stage generation pipeline (SPEC §6):
 *
 *   user prompt → brief writer → card brief → card generator → card.tsx
 *
 * Everything generated now lands as a `format: "react"` card: one TSX module
 * whose default export is a React component, compiled by {@link compileCard}
 * into the `card.js` the host injects. The compiler is part of validation —
 * a card that does not build never reaches the static checks, and the build
 * error is written for the model, so it feeds the same one-shot repair loop as
 * a failed check. Hand-written `format: "html"` cards keep working untouched;
 * nothing generates them any more.
 *
 * Generation resolves its own model (`SKILLCARD_GENERATE_MODEL`, default
 * `claude-opus-5`), its own effort level, and its own output budget, separate
 * from the runtime `llm` and `grade` services — a whole card does not fit
 * inside their 4k clamp, and card quality is worth the top tier.
 *
 * `meta.json` is *derived from the brief* server-side rather than asked of the
 * model. The brief already carries every field §2.1 needs (archetype,
 * scheduling, rubric, llm), so generating it deterministically removes an
 * entire class of malformed-metadata failures and leaves the model with one
 * job: the widget.
 */

export const DEFAULT_GENERATE_MODEL = "claude-opus-5";

/** Whole cards run 4–14 KB of TSX; the runtime 4k clamp cannot hold one. */
export const DEFAULT_GENERATE_MAX_TOKENS = 16000;

/**
 * SPEC §6 fixes the generation budget at 16k. `SKILLCARD_GENERATE_MAX_TOKENS`
 * is the escape hatch for the one card in twenty that genuinely needs more —
 * an editor plus a test runner plus a result table gets close to the ceiling.
 */
export function generateMaxTokens(): number {
  const raw = Number(process.env.SKILLCARD_GENERATE_MAX_TOKENS);
  if (!Number.isFinite(raw) || raw < 1024) return DEFAULT_GENERATE_MAX_TOKENS;
  return Math.min(Math.floor(raw), 32000);
}

/**
 * The implementation budget. `max_tokens` caps thinking *plus* the response,
 * and generation runs on models that think by default, so the card's budget
 * gets headroom on top of it rather than a document truncated by reasoning.
 */
function implementationMaxTokens(): number {
  return Math.min(generateMaxTokens() + 8000, 32000);
}

/** Planning calls produce prose, not documents — but a ten-card deck plan is long. */
const PLAN_MAX_TOKENS = 12000;

/** Hard ceiling on cards per deck build (SPEC §6, v0). */
export const MAX_DECK_CARDS = 10;

export function generateModelId(): string {
  const fromEnv = process.env.SKILLCARD_GENERATE_MODEL?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_GENERATE_MODEL;
}

/* ------------------------------------------------------------------ */
/* Model policy: effort is the cost lever (SPEC §6)                     */
/* ------------------------------------------------------------------ */

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const DEFAULT_GENERATE_EFFORT: Effort = "medium";

/**
 * How hard the model works per generation call. This — not disabling thinking —
 * is how generation spend is controlled: quality-critical generation belongs on
 * the Opus tier, where lowering effort costs less quality than switching down a
 * model tier or cutting reasoning off entirely.
 */
export function generateEffort(): Effort {
  const raw = process.env.SKILLCARD_GENERATE_EFFORT?.trim().toLowerCase();
  return EFFORTS.includes(raw as Effort) ? (raw as Effort) : DEFAULT_GENERATE_EFFORT;
}

/**
 * `output_config.effort` is not universal: Haiku-tier models reject it with a
 * 400. They are a plumbing-test model here, not a production one, so the knob
 * is simply omitted for them (and {@link sendWithParamFallbacks} catches any
 * other model that turns out to refuse it).
 */
export function supportsEffort(model: string = generateModelId()): boolean {
  return !/^claude-haiku/i.test(model);
}

/**
 * The `thinking` parameter is **never sent** by default — every model runs its
 * native default (adaptive on Opus and Sonnet, always-on for Fable, off for
 * Haiku), which is what keeps the same code working across tiers.
 *
 * `SKILLCARD_GENERATE_THINKING=disabled` is the escape hatch that forces
 * `{ type: "disabled" }` back on, for a model where reasoning is eating the
 * output budget and effort alone cannot fix it. Any other value (including
 * `default` and unset) omits the parameter.
 */
export function disablesThinking(): boolean {
  return process.env.SKILLCARD_GENERATE_THINKING?.trim().toLowerCase() === "disabled";
}

/** A 400 naming a parameter this model will not accept. */
function rejects(err: unknown, pattern: RegExp): boolean {
  return (
    APICallError.isInstance(err) &&
    err.statusCode === 400 &&
    pattern.test(err.message)
  );
}

/** Which optional request knobs are still in play for a call. */
interface Knobs {
  effort: boolean;
  thinking: boolean;
}

/**
 * The provider options for a call, given which knobs survived. `effort` becomes
 * `output_config.effort` on the wire; `thinking` is only ever sent as
 * `{ type: "disabled" }`, and only when {@link disablesThinking} asks for it —
 * omitting the parameter is what lets every tier run its native default.
 */
function knobOptions(knobs: Knobs) {
  return anthropicProviderOptions({
    ...(knobs.effort ? { effort: generateEffort() } : {}),
    ...(knobs.thinking ? { thinking: { type: "disabled" as const } } : {}),
  });
}

/**
 * Send a generation call, dropping an optional knob and retrying **once** each
 * if the model rejects it. Model support for `output_config.effort` and for
 * `thinking: { type: "disabled" }` varies by tier and moves between releases; a
 * request-shape mismatch should cost one round trip and a warning, not the
 * whole generation. Each knob can only be dropped once, so this retries at most
 * twice and never loops.
 */
async function sendWithParamFallbacks<T>(
  model: string,
  send: (knobs: Knobs) => Promise<T>,
): Promise<T> {
  let knobs: Knobs = { effort: supportsEffort(model), thinking: disablesThinking() };
  for (;;) {
    try {
      return await send(knobs);
    } catch (err) {
      if (knobs.effort && rejects(err, /effort|output_config/i)) {
        console.warn(
          `[skillcard] ${model} rejected output_config.effort — retrying without ` +
            `it. (${(err as Error).message})`,
        );
        knobs = { ...knobs, effort: false };
        continue;
      }
      if (knobs.thinking && rejects(err, /thinking/i)) {
        console.warn(
          `[skillcard] ${model} rejected thinking:{type:"disabled"} — retrying ` +
            `with the model's default. Unset SKILLCARD_GENERATE_THINKING to skip ` +
            `this round trip. (${(err as Error).message})`,
        );
        knobs = { ...knobs, thinking: false };
        continue;
      }
      throw err;
    }
  }
}

const ARCHETYPES: Archetype[] = [
  "flip",
  "choice",
  "code-challenge",
  "free-response",
  "explorable",
  "custom",
];
const SCHEDULINGS: Scheduling[] = ["srs", "interval", "adhoc"];

/* ------------------------------------------------------------------ */
/* Structured output schemas                                           */
/* ------------------------------------------------------------------ */

/**
 * Same technique as the grader in `llm.ts`: a constrained JSON schema, not a
 * "reply with JSON" instruction, so the shape is guaranteed rather than parsed
 * out of prose. Every field is required — optional fields are markedly less
 * reliable under constrained decoding than "" / 0 / false sentinels.
 */
const BRIEF_PROPERTIES = {
  title: { type: "string", description: "Short, specific, under 60 characters." },
  objective: {
    type: "string",
    description: "One or two sentences: the capability the card trains.",
  },
  archetype: { type: "string", enum: ARCHETYPES },
  scheduling: { type: "string", enum: SCHEDULINGS },
  topic: { type: "string", description: "One lowercase kebab-case slug." },
  tags: { type: "array", items: { type: "string" } },
  interactionSpec: {
    type: "string",
    description:
      "The implementation contract: what is on screen, what the learner does, " +
      "what feedback appears, how the session ends — including the real content " +
      "(questions, options, test cases, answers). 100-300 words.",
  },
  rubric: {
    type: "string",
    description: "AI grading rubric for free-response cards; \"\" otherwise.",
  },
  randomization: {
    type: "string",
    description:
      "What varies per review, derived from the host seed; \"\" if static.",
  },
  llm: {
    type: "boolean",
    description: "Card needs the raw llm service at review time.",
  },
  intervalDays: {
    type: "number",
    description: "0 unless scheduling is \"interval\".",
  },
} as const;

const BRIEF_REQUIRED = Object.keys(BRIEF_PROPERTIES);

const BRIEF_SCHEMA = {
  type: "object",
  properties: BRIEF_PROPERTIES,
  required: BRIEF_REQUIRED,
  additionalProperties: false,
} as const;

const DECK_PLAN_SCHEMA = {
  type: "object",
  properties: {
    deckId: {
      type: "string",
      description: "Lowercase kebab-case directory name for the deck.",
    },
    deckTitle: { type: "string" },
    rationale: {
      type: "string",
      description: "Two or three sentences on how the deck is structured.",
    },
    cards: { type: "array", items: BRIEF_SCHEMA },
  },
  required: ["deckId", "deckTitle", "rationale", "cards"],
  additionalProperties: false,
} as const;

/* ------------------------------------------------------------------ */
/* Model plumbing                                                      */
/* ------------------------------------------------------------------ */

/** The pieces of a completed model call the pipeline actually consumes. */
interface ModelReply {
  /**
   * The text of the **final** step. In a tool loop the earlier steps are the
   * model looking things up, not writing the card; the SDK's own `result.text`
   * means the same thing ("the full text that has been generated by the final
   * step"), and this reassembles it from the stream.
   */
  text: string;
  finishReason: FinishReason;
  rawFinishReason: string | undefined;
  /** Summed over every step, matching the SDK's `result.usage`. */
  usage: LanguageModelUsage | undefined;
  /** How many model turns the call took. 1 unless tools were called. */
  steps: number;
  /** Tool calls across all steps, for the trace metadata. */
  toolCalls: number;
}

/**
 * Run a **streamed** request and reassemble it. Nothing streams to the client
 * here; streaming is the transport because a card at full budget is a
 * long-running request, and the API asks for streaming rather than a single
 * blocking response at that size.
 *
 * Handles a tool loop as well as a single turn: text resets at each step
 * boundary so what comes back is the last step's answer rather than the model's
 * running commentary, and usage is the `finish` part's total across steps.
 *
 * Errors are re-thrown rather than left as `error` parts so the caller (and
 * {@link sendWithParamFallbacks}) sees the underlying `APICallError`.
 */
async function collectStream(
  options: Parameters<typeof streamText>[0],
): Promise<ModelReply> {
  const result = streamText({
    ...options,
    // The SDK's default error handler dumps the whole error to stderr; the
    // `error` part is re-thrown below and reported through the normal path.
    onError: () => {},
  });
  let text = "";
  let finishReason: FinishReason = "other";
  let rawFinishReason: string | undefined;
  let usage: LanguageModelUsage | undefined;
  let steps = 0;
  let toolCalls = 0;

  // `result.stream` tees on every access — read it exactly once.
  for await (const part of result.stream) {
    if (part.type === "error") throw part.error;
    if (part.type === "text-delta") {
      text += part.text;
    } else if (part.type === "start-step") {
      steps += 1;
      // Whatever the model said before reaching for a tool was not the card.
      text = "";
    } else if (part.type === "tool-call") {
      toolCalls += 1;
    } else if (part.type === "finish-step") {
      finishReason = part.finishReason;
      rawFinishReason = part.rawFinishReason;
      usage = part.usage;
    } else if (part.type === "finish") {
      finishReason = part.finishReason;
      rawFinishReason = part.rawFinishReason;
      // `totalUsage` is the sum of every step's usage (the SDK adds the cache
      // counts too), so the generation observation measures the whole loop.
      usage = part.totalUsage;
    }
  }

  return { text, finishReason, rawFinishReason, usage, steps: Math.max(steps, 1), toolCalls };
}

/** One constrained-JSON call. Throws `LlmError` if the reply is unusable. */
async function askForJson<T>(opts: {
  prompt: string;
  schema: Record<string, unknown>;
  what: string;
  /** Observation name for this planning call, e.g. `brief-writer`. */
  name: string;
  trace?: TraceSpan;
}): Promise<T> {
  const model = generateModelId();
  const generation = (opts.trace ?? noopTrace).generation(opts.name, {
    model,
    input: opts.prompt,
    modelParameters: { maxTokens: PLAN_MAX_TOKENS, effort: generateEffort() },
  });

  const unusable = (truncated: boolean, stopReason: string | null) =>
    new LlmError(
      502,
      truncated ? "plan_truncated" : "plan_unparseable",
      truncated
        ? `The ${opts.what} ran out of output budget (${PLAN_MAX_TOKENS} tokens) ` +
          `before finishing its JSON. Ask for a smaller deck.`
        : `The ${opts.what} did not return usable JSON (stop reason: ` +
          `${stopReason}). Try again, or shorten the prompt.`,
    );

  let text: string;
  let stopReason: string | null;
  let truncated: boolean;
  let usage: LanguageModelUsage | undefined;
  try {
    const response = await sendWithParamFallbacks(model, (knobs) =>
      generateText({
        model: getModel(model),
        maxOutputTokens: PLAN_MAX_TOKENS,
        // The constrained schema rides on `output_config.format` and is never
        // optional here; only `effort` is dropped when a model refuses it.
        output: Output.object({
          schema: jsonSchema<T>(opts.schema as unknown as JSONSchema7),
        }),
        messages: [{ role: "user", content: opts.prompt }],
        providerOptions: knobOptions(knobs),
      }),
    );
    text = response.text;
    stopReason = stopReasonOf(response.finishReason, response.rawFinishReason);
    truncated = hitTokenCap(response.finishReason, response.rawFinishReason);
    usage = response.usage;
  } catch (err) {
    if (NoObjectGeneratedError.isInstance(err)) {
      const reason = stopReasonOf(err.finishReason);
      generation.end({
        output: err.text ?? "",
        usageDetails: usageDetails(err.usage),
        metadata: { stopReason: reason },
      });
      throw unusable(hitTokenCap(err.finishReason), reason);
    }
    generation.fail(err);
    generation.end();
    throw err;
  }

  generation.end({
    output: text,
    usageDetails: usageDetails(usage),
    metadata: { stopReason },
  });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw unusable(truncated, stopReason);
  }
}

/* ------------------------------------------------------------------ */
/* Brief validation                                                    */
/* ------------------------------------------------------------------ */

/**
 * The schema guarantees the *shape*; this normalizes the *content* — a model
 * can still return `scheduling: "interval"` with `intervalDays: 0`, or an
 * `srs` explorable. Fixing it here keeps every downstream consumer (meta, the
 * card generator, the static checks) working from a coherent brief.
 */
export function normalizeBrief(raw: unknown): CardBrief {
  if (typeof raw !== "object" || raw === null) {
    throw new LlmError(502, "brief_invalid", "The brief writer returned no object.");
  }
  const b = raw as Partial<CardBrief>;
  const str = (value: unknown, fallback = "") =>
    typeof value === "string" ? value.trim() : fallback;

  const title = str(b.title);
  if (!title) {
    throw new LlmError(502, "brief_invalid", "The brief has no title.");
  }

  const archetype = ARCHETYPES.includes(b.archetype as Archetype)
    ? (b.archetype as Archetype)
    : "custom";

  let scheduling = SCHEDULINGS.includes(b.scheduling as Scheduling)
    ? (b.scheduling as Scheduling)
    : "srs";
  // An explorable has no right answer, so it can never be graded recall.
  if (archetype === "explorable" && scheduling === "srs") scheduling = "adhoc";

  const intervalDays =
    typeof b.intervalDays === "number" && Number.isFinite(b.intervalDays)
      ? Math.max(1, Math.round(b.intervalDays))
      : 7;

  return {
    title,
    objective: str(b.objective),
    archetype,
    scheduling,
    topic: str(b.topic) || "general",
    tags: Array.isArray(b.tags)
      ? b.tags.filter((t): t is string => typeof t === "string").slice(0, 6)
      : [],
    interactionSpec: str(b.interactionSpec),
    // Only free-response cards get the grade service; a stray rubric elsewhere
    // would advertise a service the card was never designed to call.
    rubric: archetype === "free-response" ? str(b.rubric) : "",
    randomization: str(b.randomization),
    llm: b.llm === true,
    intervalDays: scheduling === "interval" ? intervalDays : 0,
  };
}

/* ------------------------------------------------------------------ */
/* Stage 1 — the brief writer                                          */
/* ------------------------------------------------------------------ */

function deckContext(registry: CardRegistry, deckId: string): string {
  const cards = registry.all().filter((card) => card.deckId === deckId);
  if (cards.length === 0) return "_(the deck is empty — this is its first card)_";
  return cards
    .map((c) => `- ${c.meta.title} (${c.meta.archetype ?? "custom"})`)
    .join("\n");
}

export async function writeBrief(opts: {
  userPrompt: string;
  deckId: string;
  registry: CardRegistry;
  trace?: TraceSpan;
}): Promise<CardBrief> {
  const prompt = loadPrompt("brief-writer", {
    userPrompt: opts.userPrompt,
    deckId: opts.deckId,
    existingCards: deckContext(opts.registry, opts.deckId),
  });
  const raw = await askForJson<unknown>({
    prompt,
    schema: BRIEF_SCHEMA,
    what: "brief writer",
    name: "brief-writer",
    trace: opts.trace,
  });
  return normalizeBrief(raw);
}

/* ------------------------------------------------------------------ */
/* Deck orchestration (journey 2)                                      */
/* ------------------------------------------------------------------ */

export async function planDeck(opts: {
  userPrompt: string;
  deckId?: string;
  trace?: TraceSpan;
}): Promise<DeckPlan> {
  const prompt = loadPrompt("deck-orchestrator", {
    userPrompt: opts.userPrompt,
    maxCards: String(MAX_DECK_CARDS),
    deckIdNote: opts.deckId
      ? ` The user has already chosen \`${opts.deckId}\` — use exactly that.`
      : "",
  });
  const raw = await askForJson<Record<string, unknown>>({
    prompt,
    schema: DECK_PLAN_SCHEMA,
    what: "deck orchestrator",
    name: "deck-orchestrator",
    trace: opts.trace,
  });

  const cards = Array.isArray(raw.cards) ? raw.cards : [];
  if (cards.length === 0) {
    throw new LlmError(502, "plan_empty", "The deck plan contained no cards.");
  }

  const deckId = safeDeckId(
    opts.deckId ?? (typeof raw.deckId === "string" ? raw.deckId : ""),
  );

  return {
    deckId,
    deckTitle:
      typeof raw.deckTitle === "string" && raw.deckTitle.trim()
        ? raw.deckTitle.trim()
        : deckId,
    rationale: typeof raw.rationale === "string" ? raw.rationale : "",
    // The cap is enforced here, not in the schema: JSON-schema array bounds are
    // not part of the supported constrained-output subset.
    cards: cards.slice(0, MAX_DECK_CARDS).map(normalizeBrief),
  };
}

/* ------------------------------------------------------------------ */
/* Stage 2 — the card generator                                        */
/* ------------------------------------------------------------------ */

/** One few-shot example: a real card from `decks/`, never a copy kept in the prompt. */
export interface CardExample {
  archetype: string;
  /** The example's `meta.json`, pretty-printed. */
  meta: string;
  /** `card.tsx` for a react example; the legacy `card.html` otherwise. */
  source: string;
  format: CardFormat;
}

/**
 * Pick the card the generator is shown. React examples win outright — an HTML
 * card is the wrong shape now, and showing one teaches the model to write the
 * format we no longer accept. The html fallback only matters before the first
 * demo card is converted; when it fires, the example is labelled so the model
 * treats it as subject matter rather than as a template.
 */
function exampleFor(registry: CardRegistry, archetype: Archetype): CardExample {
  const all = registry.all();
  const react = all.filter((c) => c.meta.format === "react");
  const isDemo = (c: IndexedCard) => c.deckId === "demo";
  const matches = (c: IndexedCard) => c.meta.archetype === archetype;

  const match =
    react.find((c) => isDemo(c) && matches(c)) ??
    react.find(matches) ??
    react.find(isDemo) ??
    react[0] ??
    all.find((c) => isDemo(c) && matches(c)) ??
    all.find(matches) ??
    all.find((c) => isDemo(c) && c.meta.archetype === "flip") ??
    all[0];

  if (!match) {
    throw new LlmError(
      500,
      "no_example",
      "No seed cards are indexed, so there is no archetype example to show the " +
        "generator. Add the demo deck under decks/demo/cards/ and reindex.",
    );
  }

  const format: CardFormat = match.meta.format === "react" ? "react" : "html";
  const source =
    format === "react"
      ? registry.source(match.id)
      : `/* No React example exists in this install yet — the card below is the\n` +
        `   LEGACY HTML card of this archetype, shown only for its subject matter\n` +
        `   and its level of finish. Do NOT copy its structure: write a TSX module\n` +
        `   exactly as section 1 describes. */\n\n` +
        registry.html(match.id);

  return {
    archetype: match.meta.archetype ?? "custom",
    meta: JSON.stringify(match.meta, null, 2),
    source,
    format,
  };
}

function repairSection(previousSource?: string, complaint?: string): string {
  if (!previousSource) return "";
  return [
    "## 9. Repair request",
    "",
    "This card already exists and needs fixing. What is wrong with it:",
    "",
    complaint && complaint.trim() ? complaint.trim() : "(no detail given)",
    "",
    "The current card, in full:",
    "",
    "```tsx",
    previousSource,
    "```",
    "",
  ].join("\n");
}

/** What a `card.tsx` may legitimately begin with, once prose is stripped. */
const MODULE_START =
  /^\s*(?:\/\/|\/\*|import\s|export\s|"use |'use |type\s|interface\s|const\s|let\s|var\s|function\s|class\s|async\s+function\s)/;

/**
 * Pull the `card.tsx` module out of a model reply.
 *
 * Models fence code even when told not to, and sometimes narrate before it. A
 * TSX module has no `</html>` to anchor on, so the rules are: prefer the
 * contents of a fenced block that looks like a module, otherwise drop any prose
 * preamble by cutting to the first line that could start one (an `import`, a
 * comment, or a top-level declaration). Anything that leaves nothing behind
 * returns `""`, which the caller reports as an empty card.
 */
export function extractCardSource(raw: string): string {
  let text = raw.replace(/^﻿/, "").trim();

  // ```tsx … ``` / ```jsx / ```typescript / ```js / bare ``` — take the longest
  // fenced block that reads like a module, so a fenced snippet quoted inside
  // commentary cannot beat the real answer.
  const fences = [...text.matchAll(/```[a-zA-Z]*\s*\r?\n([\s\S]*?)```/g)]
    .map((m) => (m[1] ?? "").trim())
    .filter((body) => MODULE_START.test(body) || /export\s+default/.test(body));
  if (fences.length > 0) {
    text = fences.reduce((a, b) => (b.length > a.length ? b : a));
  } else if (text.startsWith("```")) {
    // An unterminated fence (the reply was cut off, or the model forgot to
    // close it): drop the opening line and keep the rest.
    text = text.replace(/^```[a-zA-Z]*[ \t]*\r?\n?/, "").trim();
  }

  if (!MODULE_START.test(text)) {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((line) => MODULE_START.test(line));
    if (start > 0) text = lines.slice(start).join("\n");
  }

  // A trailing "That's it!" after the module is rare but harmless to leave; a
  // trailing fence is not.
  text = text.replace(/\r?\n```[a-zA-Z]*\s*$/, "");

  return text.trim();
}

/* ------------------------------------------------------------------ */
/* view_component — the generator's window into the kit                 */
/* ------------------------------------------------------------------ */

/**
 * How many model turns the implementation call may take. Every turn but the
 * last is the model reading kit source, so this is "seven lookups, then write
 * the card" — comfortably more than any card has needed, and a hard stop if a
 * model ever decides to read the whole library.
 */
export const MAX_IMPLEMENTATION_STEPS = 8;

const VIEW_COMPONENT_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description:
        "The exported name, exactly as it appears in the catalogue — " +
        '"CodeRunner", "useCard", "shuffle".',
    },
  },
  required: ["name"],
  additionalProperties: false,
} as const;

/**
 * The one tool the card generator gets: the full source of any `@skillcard/kit`
 * export, by name.
 *
 * The prompt can only afford one line per export, and one line is not enough to
 * get `<CodeRunner>`'s props right. Rather than pay for the whole kit in every
 * prompt, the model reads what it is actually going to use. A lookup costs a few
 * thousand tokens; a guessed prop name costs a compile failure and a whole
 * repair round.
 *
 * `trace` is the implementation generation observation, closed over so each
 * lookup lands under the model call that asked for it. The executor never
 * throws — an unknown name comes back *as the tool result*, listing the valid
 * ones, so the model corrects itself on the next step.
 */
export function viewComponentTool(trace: TraceSpan) {
  return tool({
    description:
      "Read the full source of one @skillcard/kit export (component, hook or " +
      "util) — its real props, defaults and behaviour. Call it for anything " +
      "you are about to build on and do not know cold.",
    inputSchema: jsonSchema<{ name: string }>(
      VIEW_COMPONENT_SCHEMA as unknown as JSONSchema7,
    ),
    execute: ({ name }) => {
      const span = trace.child("view_component", { input: { name } });
      const result = viewKitSource(name);
      span.end({
        output: result.text,
        metadata: {
          resolved: result.name ?? null,
          path: result.path ?? null,
          chars: result.text.length,
          ok: result.ok,
        },
        ...(result.ok ? {} : { level: "WARNING" as const }),
      });
      return result.text;
    },
  });
}

/**
 * Stage 2: turn a brief into a `card.tsx` module. The returned source is not
 * yet known to compile — {@link buildAndCheckCard} is what decides that.
 *
 * The model may spend turns calling `view_component` before it answers; the
 * card is whatever the **last** step says. A model that never calls the tool
 * runs exactly as it did before this existed: one step, one document.
 */
export async function implementCard(opts: {
  brief: CardBrief;
  registry: CardRegistry;
  /** The `card.tsx` being repaired, when this is a fix rather than a first pass. */
  previousSource?: string;
  complaint?: string;
  trace?: TraceSpan;
}): Promise<string> {
  const example = exampleFor(opts.registry, opts.brief.archetype);
  const prompt = loadPrompt("card-generator", {
    brief: JSON.stringify(opts.brief, null, 2),
    exampleArchetype: example.archetype,
    exampleMeta: example.meta,
    exampleSource: example.source,
    componentCatalogue: renderComponentCatalogue(),
    repairRequest: repairSection(opts.previousSource, opts.complaint),
  });

  const model = generateModelId();
  const generation = (opts.trace ?? noopTrace).generation(
    opts.previousSource ? "card-fix" : "card-implementation",
    {
      model,
      input: prompt,
      modelParameters: {
        maxTokens: implementationMaxTokens(),
        effort: generateEffort(),
      },
      metadata: {
        archetype: opts.brief.archetype,
        exampleArchetype: example.archetype,
        exampleFormat: example.format,
        ...(opts.complaint ? { complaint: opts.complaint } : {}),
      },
    },
  );

  // One tool set for the whole call, so every lookup — including the ones a
  // `sendWithParamFallbacks` retry repeats — hangs off this generation.
  const tools: ToolSet = { view_component: viewComponentTool(generation) };

  let response: ModelReply;
  try {
    response = await sendWithParamFallbacks(model, (knobs) =>
      // Streamed, then reassembled: a card at full budget on a thinking model
      // is a long-running request, and those must be streamed. Nothing is
      // forwarded to the client — the caller wants the whole document.
      collectStream({
        model: getModel(model),
        maxOutputTokens: implementationMaxTokens(),
        messages: [{ role: "user", content: prompt }],
        providerOptions: knobOptions(knobs),
        tools,
        // Without a stop condition the SDK would answer the first tool call and
        // stop; with it the model can look things up and then write the card.
        stopWhen: stepCountIs(MAX_IMPLEMENTATION_STEPS),
      }),
    );
  } catch (err) {
    generation.fail(err);
    generation.end();
    throw err;
  }

  const stopReason = stopReasonOf(response.finishReason, response.rawFinishReason);
  const source = extractCardSource(response.text);
  generation.end({
    output: source || response.text,
    usageDetails: usageDetails(response.usage),
    metadata: {
      stopReason,
      sourceChars: source.length,
      steps: response.steps,
      toolCalls: response.toolCalls,
    },
  });
  if (hitTokenCap(response.finishReason, response.rawFinishReason)) {
    throw new LlmError(
      502,
      "card_truncated",
      `The card was cut off at the ${implementationMaxTokens()}-token output ` +
        `budget (${source.length} characters produced). Ask for a simpler card, ` +
        `lower SKILLCARD_GENERATE_EFFORT, or raise SKILLCARD_GENERATE_MAX_TOKENS.`,
    );
  }
  if (!source && response.finishReason === "tool-calls") {
    throw new LlmError(
      502,
      "tool_loop_exhausted",
      `The generator was still reading kit source after ` +
        `${MAX_IMPLEMENTATION_STEPS} steps (${response.toolCalls} view_component ` +
        `calls) and never wrote the card. Try again.`,
    );
  }
  if (!source) {
    throw new LlmError(
      502,
      "empty_card",
      `The generator returned no card.tsx module (stop reason: ${stopReason}).`,
    );
  }
  return source;
}

/* ------------------------------------------------------------------ */
/* meta.json, derived from the brief (SPEC §2.1)                        */
/* ------------------------------------------------------------------ */

export function slugify(input: string, fallback = "card"): string {
  const slug = input
    .toLowerCase()
    // `_` survives: a deck id like `_scratch` is a legitimate directory name.
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || fallback;
}

/** Deck ids become directory names — never trust one straight off the wire. */
export function safeDeckId(input: string): string {
  const slug = slugify(input, "");
  if (!slug) {
    throw new LlmError(
      400,
      "bad_deck_id",
      "deckId must contain at least one letter or digit",
    );
  }
  return slug;
}

export function metaFromBrief(
  brief: CardBrief,
  generator: CardGenerator,
): CardMeta {
  const meta: CardMeta = {
    id: `c_${slugify(brief.title).replace(/-/g, "_")}_${crypto
      .randomUUID()
      .slice(0, 6)}`,
    specVersion: 1,
    // Everything generated is a react card. `libs` is filled in from the
    // compiler once the source exists — never asked of the model.
    format: "react",
    title: brief.title,
    topic: brief.topic,
    tags: brief.tags,
    archetype: brief.archetype,
    scheduling: brief.scheduling,
    randomized: brief.randomization.length > 0,
    createdAt: generator.createdAt,
    generator,
  };
  if (brief.scheduling === "interval") {
    meta.interval = { days: brief.intervalDays || 7 };
  }
  if (brief.rubric) {
    meta.grading = { rubric: brief.rubric, enrich: true };
  }
  if (brief.llm) {
    meta.llm = { enabled: true };
  }
  return meta;
}

/* ------------------------------------------------------------------ */
/* Static checks (SPEC §6 — server-side half of validation)             */
/* ------------------------------------------------------------------ */

/** `src`/`href` values a sandboxed, self-contained card may legitimately use. */
const INLINE_URL = /^(#|data:|blob:|about:blank$|javascript:void)/i;

/**
 * The legacy `format: "html"` checks. Nothing generates HTML cards any more,
 * but `/api/generate/keep` will still accept one, and a hand-authored card
 * validated through this path must keep validating exactly as it did.
 */
export function checkHtml(html: string): string[] {
  const problems: string[] = [];

  if (!/^\s*<!doctype html|^\s*<html[\s>]/i.test(html)) {
    problems.push("card.html does not start with a <!doctype html> document");
  }
  if (!/<\/html>\s*$/i.test(html)) {
    problems.push("card.html is not a complete document (no closing </html>)");
  }
  if (!html.includes("card:ready")) {
    problems.push("the card never sends card:ready, so the host will never init it");
  }
  if (!html.includes("card:complete")) {
    problems.push("the card never sends card:complete, so the session can never end");
  }

  const external = new Set<string>();
  const attr = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const m of html.matchAll(attr)) {
    const value = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (value.length === 0 || INLINE_URL.test(value)) continue;
    external.add(value.slice(0, 80));
  }
  for (const value of external) {
    problems.push(`external reference "${value}" — cards must be self-contained`);
  }

  if (/@import\b/i.test(html)) {
    problems.push("@import is not available in the sandbox — inline the CSS");
  }
  if (/\burl\(\s*['"]?(?:https?:)?\/\//i.test(html)) {
    problems.push("a CSS url() points off-origin — embed the asset as a data: URI");
  }
  if (/\bimport\s*\(?\s*['"](?:https?:)?\/\//i.test(html)) {
    problems.push("a module import points off-origin — inline the code");
  }

  return problems;
}

export function checkMeta(meta: unknown): string[] {
  const problems: string[] = [];
  try {
    const parsed = validateMeta(JSON.parse(JSON.stringify(meta)), "meta.json");
    if (parsed.specVersion !== 1) {
      problems.push(`meta.json specVersion must be 1, got ${parsed.specVersion}`);
    }
    if (parsed.archetype && !ARCHETYPES.includes(parsed.archetype)) {
      problems.push(`meta.json archetype "${parsed.archetype}" is not a known archetype`);
    }
    if (parsed.title.trim().length === 0) {
      problems.push("meta.json title is empty");
    }
    if (parsed.grading && typeof parsed.grading.rubric !== "string") {
      problems.push("meta.json grading is present but has no rubric string");
    }
  } catch (err) {
    problems.push((err as Error).message);
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* Static checks — the `format: "react"` half                           */
/* ------------------------------------------------------------------ */

/** `export default …`, or `export { X as default }`. */
const DEFAULT_EXPORT = /(?:^|[\n;])\s*export\s+default\s|export\s*\{[^}]*\bas\s+default\b/;

/**
 * A call to `complete(…)` — destructured off `useCard()` or reached through it.
 * Case-sensitive and word-bounded on purpose: `onComplete(` is a prop, not the
 * end of the session.
 */
const COMPLETE_CALL = /\bcomplete\s*\(/;

/**
 * Everything about a `card.tsx` that can be decided from the source text alone.
 * The other half of the react checks is "it compiles", which only
 * {@link buildAndCheckCard} can answer.
 *
 * These are deliberately the same two questions the HTML checks asked — does
 * the host get a card, and can the session ever end — rewritten for a format
 * where the runtime owns the lifecycle. The card no longer sends `card:ready`
 * (the runtime does, after mounting the default export), so the export *is* the
 * readiness check.
 */
export function checkReactSource(source: string): string[] {
  const problems: string[] = [];

  if (!DEFAULT_EXPORT.test(source)) {
    problems.push(
      "card.tsx has no default export, so the runtime has no component to " +
        "mount — end the module with `export default function Card() { … }`",
    );
  }
  if (!COMPLETE_CALL.test(source)) {
    problems.push(
      "the card never calls complete(), so the session can never end — take " +
        "`complete` from useCard() and call it (with a grade for srs cards) " +
        "when the learner is done",
    );
  }

  return problems;
}

/** A checked card: the problems to repair, and the bundle when there were none. */
export interface CheckedCard {
  problems: string[];
  /** `null` when the source did not compile. */
  compiled: CompiledCard | null;
}

/**
 * The full react validation pass: static checks plus a real compile.
 *
 * The compiler is the strictest reviewer in the pipeline — it catches syntax
 * errors, unresolved identifiers and, above all, imports a sandboxed card
 * cannot have. Its message is written for the model (see `cardBuild.ts`), so it
 * is passed straight through as a problem and lands verbatim in the repair
 * complaint.
 *
 * `meta.libs` is a *result* of compilation, so it is filled in here rather than
 * derived from the brief: the allowlisted libraries a card actually imports are
 * only knowable once the module has been parsed.
 */
export async function buildAndCheckCard(
  meta: CardMeta,
  source: string,
): Promise<CheckedCard> {
  const problems = [...checkMeta(meta), ...checkReactSource(source)];
  let compiled: CompiledCard | null = null;

  try {
    compiled = await compileCard(source);
    if (compiled.libs.length > 0) meta.libs = compiled.libs;
    else delete meta.libs;
  } catch (err) {
    if (!(err instanceof CardCompileError)) throw err;
    // The compiler's complaint leads: everything else is downstream of it.
    problems.unshift(err.message);
  }

  return { problems, compiled };
}

/** Format-aware static checks. `meta.format` decides which body is being checked. */
export function checkCard(meta: CardMeta, body: string): string[] {
  return meta.format === "react"
    ? [...checkMeta(meta), ...checkReactSource(body)]
    : [...checkMeta(meta), ...checkHtml(body)];
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

export interface SavedCard {
  cardId: string;
  deckId: string;
  /** Path relative to the project root, for logging. */
  path: string;
}

/** Files always end in a newline — these are checked into git and hand-edited. */
function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/**
 * Write the card package, creating the deck if it is new:
 *
 *  - `format: "react"` → `card.tsx` + `card.js` + `meta.json`
 *  - `format: "html"`  → `card.html` + `meta.json`
 *
 * `card.tsx` is the source of truth and `card.js` is a build artifact, but both
 * are written: the artifact is what the host injects, and shipping it means a
 * fresh clone renders every card without a build step. The registry recompiles
 * whenever `card.tsx` is newer, so hand-editing the source is enough.
 *
 * The caller is responsible for having run the checks — nothing unchecked
 * should reach the disk.
 */
export function saveCard(opts: {
  deckId: string;
  meta: CardMeta;
  /** `format: "react"` — the `card.tsx` module. */
  source?: string;
  /** `format: "react"` — the compiled bundle from {@link compileCard}. */
  js?: string;
  /** `format: "html"` — the complete document. */
  html?: string;
  /** Overrides `PATHS.decks`; tests write into a throwaway tree. */
  decksDir?: string;
}): SavedCard {
  const deckId = safeDeckId(opts.deckId);
  const cardsDir = join(opts.decksDir ?? PATHS.decks, deckId, "cards");
  const react = opts.meta.format === "react";

  if (react && (!opts.source || !opts.js)) {
    throw new LlmError(
      500,
      "card_incomplete",
      'a `format: "react"` card needs both its card.tsx source and its ' +
        "compiled card.js before it can be saved",
    );
  }
  if (!react && !opts.html) {
    throw new LlmError(
      500,
      "card_incomplete",
      'a `format: "html"` card needs its card.html document before it can be saved',
    );
  }

  let name = slugify(opts.meta.title);
  let dir = join(cardsDir, name);
  for (let n = 2; existsSync(dir) && n < 100; n++) {
    name = `${slugify(opts.meta.title)}-${n}`;
    dir = join(cardsDir, name);
  }

  mkdirSync(dir, { recursive: true });
  if (react) {
    writeFileSync(join(dir, "card.tsx"), withNewline(opts.source!), "utf8");
    writeFileSync(join(dir, "card.js"), withNewline(opts.js!), "utf8");
  } else {
    writeFileSync(join(dir, "card.html"), opts.html!, "utf8");
  }
  writeFileSync(
    join(dir, "meta.json"),
    `${JSON.stringify(opts.meta, null, 2)}\n`,
    "utf8",
  );

  return { cardId: opts.meta.id, deckId, path: `decks/${deckId}/cards/${name}` };
}
