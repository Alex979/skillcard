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
  type AnthropicCallOptions,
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

export const THINKING_MODES = ["summarized", "omitted", "disabled"] as const;
export type ThinkingMode = (typeof THINKING_MODES)[number];

/**
 * What the model does with its reasoning, and whether anyone gets to see it.
 *
 * Thinking itself is not the question — on the Opus and Sonnet tiers it is
 * adaptive and on by default, and it is billed as output tokens either way.
 * What `display` controls is whether the reasoning comes *back*: the API
 * defaults to `"omitted"`, which returns thinking blocks with empty text. That
 * default is why reasoning never appeared in a trace no matter how the tracing
 * was wired — there was nothing in the response to record.
 *
 * `summarized` is the default here because the tool loop in
 * {@link implementCard} is the one place where "what was the model thinking
 * between step 2 and step 3" is the whole question. It is a summary, not raw
 * chain-of-thought, and it changes neither token counts nor cost.
 *
 * `SKILLCARD_GENERATE_THINKING` overrides: `omitted` keeps thinking on but
 * hidden (the old behaviour), `disabled` turns it off entirely for a model where
 * reasoning is eating the output budget and effort alone cannot fix it.
 */
export function thinkingMode(): ThinkingMode {
  const raw = process.env.SKILLCARD_GENERATE_THINKING?.trim().toLowerCase();
  return THINKING_MODES.includes(raw as ThinkingMode)
    ? (raw as ThinkingMode)
    : "summarized";
}

/** {@link thinkingMode} as the provider's `thinking` parameter. */
function thinkingOption(): AnthropicCallOptions["thinking"] {
  const mode = thinkingMode();
  return mode === "disabled"
    ? { type: "disabled" }
    : { type: "adaptive", display: mode };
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
 * `output_config.effort` on the wire; `thinking` carries {@link thinkingMode}.
 * Dropping the `thinking` knob falls back to omitting the parameter entirely,
 * which is what lets a tier that rejects it run its native default.
 */
function knobOptions(knobs: Knobs) {
  return anthropicProviderOptions({
    ...(knobs.effort ? { effort: generateEffort() } : {}),
    ...(knobs.thinking ? { thinking: thinkingOption() } : {}),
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
  let knobs: Knobs = { effort: supportsEffort(model), thinking: true };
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
          `[skillcard] ${model} rejected the thinking parameter — retrying with ` +
            `the model's default (reasoning will not appear in traces). Set ` +
            `SKILLCARD_GENERATE_THINKING=omitted to skip this round trip. ` +
            `(${(err as Error).message})`,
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
      // Last-wins on purpose: this call can take several steps, and the final
      // step's own `usage` — set just above — would under-report the tool loop
      // by every turn that came before it.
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
    // `activate` is what makes the AI SDK's own spans (`invoke_agent`, `chat`)
    // land under this observation instead of as detached roots — see
    // {@link TraceSpan.activate}.
    const response = await generation.activate(() =>
      sendWithParamFallbacks(model, (knobs) =>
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
      ),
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

/**
 * What a `card.tsx` may legitimately begin with, once prose is stripped.
 * Deliberately wide: every top-level form TypeScript allows as a first
 * statement is here (decorators, `declare`, `enum`, `namespace`, `abstract
 * class`, a leading arrow const), because a form missing from this list is a
 * form {@link extractCardSource} would otherwise fail to recognise.
 */
const MODULE_START =
  /^\s*(?:\/\/|\/\*|@[A-Za-z_$]|"use |'use |import[\s({]|export[\s{*]|type\s|interface\s|enum\s|namespace\s|declare\s|abstract\s+class\s|const\s|let\s|var\s|function[\s*]|async\s+function\s|class\s)/;

/** A line that opens a fenced block: ``` / ~~~, up to three spaces of indent. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\r\n]*)$/;

/** A line that is nothing but a fence marker (an opener or a closer). */
const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*[A-Za-z0-9+#.-]*[ \t]*$/;

/** A prose line this is not: dropping it would drop code. */
const CODE_ISH = /[;{}]\s*$|=>|<\/[A-Za-z]/;

interface FencedBlock {
  body: string;
  /** Whether a matching closing fence was actually found. */
  closed: boolean;
}

/**
 * Split a reply into fenced blocks, CommonMark-style: a block is closed by a
 * line at line start containing **only** a run of the opening character at
 * least as long as the opening run.
 *
 * The discipline is the whole point. A naive `/```[\s\S]*?```/` closes on the
 * first three backticks *anywhere* — including inside the card's own string
 * literals — and hands back a module truncated mid-file that still starts with
 * `import`, so it passes every "does this look like a module" filter and only
 * fails at compile time, burning the single repair round on a card the model
 * wrote correctly.
 */
function parseFences(text: string): FencedBlock[] {
  const lines = text.split(/\r?\n/);
  const blocks: FencedBlock[] = [];

  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]!);
    if (!open) continue;

    const marker = open[1]!;
    const closer = new RegExp(`^ {0,3}[${marker[0]!}]{${marker.length},}[ \t]*$`);
    const body: string[] = [];
    let closed = false;

    for (i++; i < lines.length; i++) {
      if (closer.test(lines[i]!)) {
        closed = true;
        break;
      }
      body.push(lines[i]!);
    }
    blocks.push({ body: body.join("\n"), closed });
  }

  return blocks;
}

/**
 * The fenced path: pick the block that is the card.
 *
 * Ranking, in order: a block whose body *begins* like a module beats one that
 * merely contains module-ish text; among those, one with a default export beats
 * one without (an illustrative snippet rarely exports a component); among
 * those, a properly closed block beats an unterminated one; and the **last**
 * qualifying block wins, because a model that shows a sketch before the answer
 * puts the answer last. Length is never a tie-break — a longer alternative
 * snippet after the real card used to win on length alone and got compiled,
 * checked and saved in its place.
 */
function fromFences(text: string, depth = 0): string | null {
  const blocks = parseFences(text);
  if (blocks.length === 0) return null;

  const candidates = blocks.filter((b) => MODULE_START.test(b.body));
  if (candidates.length > 0) {
    const exporting = candidates.filter((b) => DEFAULT_EXPORT.test(b.body));
    const pool = exporting.length > 0 ? exporting : candidates;
    const closed = pool.filter((b) => b.closed);
    return (closed.length > 0 ? closed : pool).at(-1)!.body.trim();
  }

  // ````…``` — a four-backtick fence wrapping the real one, which is what a
  // model reaches for when the card itself contains a fence. One level in.
  if (depth < 2) {
    for (const block of [...blocks].reverse()) {
      const inner = fromFences(block.body, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

/** Drop a stray fence marker left at either end of an otherwise bare reply. */
function stripStrayFences(text: string): string {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && FENCE_LINE.test(lines[0]!)) lines.shift();
  while (lines.length > 0 && FENCE_LINE.test(lines.at(-1)!)) lines.pop();
  return lines.join("\n").trim();
}

/**
 * The unfenced path: a bare module, possibly behind a prose preamble.
 *
 * Cutting to the first module-ish line is only safe when everything dropped is
 * demonstrably prose. If the preamble contains anything that reads as code, the
 * cut would silently truncate the module — so this raises instead. A reply with
 * no module in it at all is not an error here; it comes back as `""` and the
 * caller reports it with the stop reason attached.
 */
function fromProse(text: string): string {
  const body = stripStrayFences(text);
  if (!body) return "";
  if (MODULE_START.test(body)) return body;

  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => MODULE_START.test(line));
  if (start < 0) return "";

  const dropped = lines.slice(0, start);
  if (dropped.some((line) => CODE_ISH.test(line))) {
    throw new LlmError(
      502,
      "card_unextractable",
      "The generator's reply could not be resolved into a single card.tsx " +
        "module: the module is preceded by text that is itself code, so any " +
        "cut would truncate the card. Try again.",
    );
  }
  return lines.slice(start).join("\n").trim();
}

/**
 * Pull the `card.tsx` module out of a model reply.
 *
 * Models fence code even when told not to, and sometimes narrate before it. A
 * TSX module has no `</html>` to anchor on, so extraction is a heuristic — and
 * the one rule it obeys is that a wrong answer must be *loud*: it returns the
 * module, returns `""` when the reply contains no module at all, or throws an
 * `LlmError` when it can see a module but cannot honestly say where it ends.
 * What it never does is return a plausible-looking fragment of one.
 *
 * @throws {LlmError} `card_unextractable` when the reply is unresolvable.
 */
export function extractCardSource(raw: string): string {
  const text = raw.replace(/^﻿/, "").trim();
  if (!text) return "";
  return fromFences(text) ?? fromProse(text);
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
    // `activate` covers the whole call, stream consumption included, so the AI
    // SDK's per-step `chat` spans and per-lookup `execute_tool` spans nest under
    // this observation — that tree *is* the reason for the port.
    response = await generation.activate(() =>
      sendWithParamFallbacks(model, (knobs) =>
        // Streamed, then reassembled: a card at full budget on a thinking model
        // is a long-running request, and those must be streamed. Nothing is
        // forwarded to the client — the caller wants the whole document.
        collectStream({
          model: getModel(model),
          maxOutputTokens: implementationMaxTokens(),
          messages: [{ role: "user", content: prompt }],
          providerOptions: knobOptions(knobs),
          tools,
          // Without a stop condition the SDK would answer the first tool call
          // and stop; with it the model can look things up and then write the
          // card.
          stopWhen: stepCountIs(MAX_IMPLEMENTATION_STEPS),
        }),
      ),
    );
  } catch (err) {
    generation.fail(err);
    generation.end();
    throw err;
  }

  const stopReason = stopReasonOf(response.finishReason, response.rawFinishReason);

  // Extraction reports an unresolvable reply by throwing; the observation is
  // closed either way, so a failed extraction is still visible in the trace
  // with the text that caused it.
  let source = "";
  let unextractable: LlmError | null = null;
  try {
    source = extractCardSource(response.text);
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    unextractable = err;
  }

  generation.end({
    output: source || response.text,
    usageDetails: usageDetails(response.usage),
    metadata: {
      stopReason,
      sourceChars: source.length,
      steps: response.steps,
      toolCalls: response.toolCalls,
      ...(unextractable ? { extractionError: unextractable.message } : {}),
    },
    ...(unextractable ? { level: "WARNING" as const } : {}),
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
  if (unextractable) throw unextractable;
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
 * The identifier `complete`, used as a value — a call `complete(…)`, a
 * reference `onGrade={complete}`, a rename `const { complete: finish } = …`, or
 * a method call `card.complete(…)`.
 *
 * Word-bounded on both sides so `onComplete`, `isComplete` and `completed` are
 * not it, and run against source with comments and string bodies removed so a
 * `complete(` that only ever appears in a comment or in a code sample the card
 * *displays* is not it either. Both halves matter: the loose version passed
 * cards that could never end the session, and the call-only version failed
 * correct cards that pass `complete` by reference.
 */
const COMPLETE_REFERENCE = /(?<![\w$])complete(?![\w$])/;

/** `src`/`href`-shaped attributes and properties a card might point somewhere. */
const URL_ATTRIBUTE =
  /\b(?:src|srcSet|href|xlinkHref|poster|action|formAction|data|codeBase)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)\s*\})/g;

/** An absolute or protocol-relative URL: `https://host/…`, `//host/…`. */
const OFF_ORIGIN_URL = /(?:\bhttps?:)?\/\/[A-Za-z0-9._~%-]+\.[A-Za-z]{2,}[^\s"'`)\]}<>]*/g;

/** XML/SVG namespace URIs. Never fetched, and every inline `<svg>` carries one. */
const INERT_URL = /^(?:https?:)?\/\/(?:[A-Za-z0-9-]+\.)*w3\.org\//i;

/** Browser APIs that put a request on the wire. */
const NETWORK_APIS: Array<[RegExp, string]> = [
  [/\bfetch\s*\(/, "fetch()"],
  [/\bnew\s+XMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bnew\s+WebSocket\b/, "WebSocket"],
  [/\bnew\s+EventSource\b/, "EventSource"],
  [/\bnavigator\s*\.\s*sendBeacon\s*\(/, "navigator.sendBeacon()"],
];

/**
 * A TSX module, split two ways in one pass:
 *
 *  - `text` — comments removed, string and template bodies intact. What the URL
 *    checks read: a URL in a string literal is exactly what they are looking
 *    for, and a URL in a comment is inert.
 *  - `code` — comments removed *and* literal bodies blanked. What the identifier
 *    checks read, so `complete(` inside a comment or inside learner code the
 *    card feeds to `<CodeRunner>` is not mistaken for the card's own call.
 *
 * `balanced` reports whether every literal opened was closed. JSX text is not
 * JavaScript — `<p>Don't</p>` carries an apostrophe that is not a quote — so a
 * leading-punctuation guard keeps prose apostrophes out of string state, and
 * when the scan ends mid-literal anyway the caller falls back to `text` rather
 * than trusting a `code` with half the module blanked out of it.
 */
function scanSource(source: string): { code: string; text: string; balanced: boolean } {
  const codeOut: string[] = [];
  const textOut: string[] = [];
  const stack: Array<"single" | "double" | "template" | "expr"> = [];
  let comment: "line" | "block" | null = null;

  /** The last thing emitted as code: one punctuator, or a whole identifier. */
  const precedingToken = (): string => {
    let j = codeOut.length - 1;
    while (j >= 0 && /\s/.test(codeOut[j]!)) j--;
    if (j < 0) return "";
    if (!/[\w$]/.test(codeOut[j]!)) return codeOut[j]!;
    let word = "";
    for (; j >= 0 && /[\w$]/.test(codeOut[j]!); j--) word = codeOut[j]! + word;
    return word;
  };

  /** A quote opens a string only where a value can legally start. */
  const opensLiteral = () => {
    const token = precedingToken();
    return (
      token === "" ||
      /^[([{,;:=+\-*/%?&|!<>~^]$/.test(token) ||
      /^(?:return|typeof|case|in|of|do|else|yield|await|new|delete|void|instanceof|throw)$/.test(
        token,
      )
    );
  };

  const emit = (ch: string, literal: boolean) => {
    textOut.push(ch);
    codeOut.push(literal && ch !== "\n" ? " " : ch);
  };
  const skip = (ch: string) => {
    // Comments vanish, but their newlines stay so line-anchored patterns and
    // the offsets a human reads out of a complaint still line up.
    if (ch === "\n") {
      textOut.push("\n");
      codeOut.push("\n");
    }
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];
    const state = stack.at(-1);
    const inLiteral = state === "single" || state === "double" || state === "template";

    if (comment) {
      if (comment === "line" && ch === "\n") comment = null;
      else if (comment === "block" && ch === "*" && next === "/") {
        comment = null;
        i++;
        continue;
      }
      skip(ch);
      continue;
    }

    if (!inLiteral && ch === "/" && (next === "/" || next === "*")) {
      comment = next === "/" ? "line" : "block";
      i++;
      continue;
    }

    if (inLiteral && ch === "\\") {
      emit(ch, true);
      if (next !== undefined) emit(next, true);
      i++;
      continue;
    }

    if (
      (state === "single" && ch === "'") ||
      (state === "double" && ch === '"') ||
      (state === "template" && ch === "`")
    ) {
      stack.pop();
      emit(ch, false);
      continue;
    }
    if (state === "template") {
      if (ch === "$" && next === "{") {
        stack.push("expr");
        emit("$", false);
        emit("{", false);
        i++;
        continue;
      }
      emit(ch, true);
      continue;
    }
    if (inLiteral) {
      emit(ch, true);
      continue;
    }

    if (state === "expr" && ch === "}") {
      stack.pop();
      emit(ch, false);
      continue;
    }
    if (state === "expr" && ch === "{") {
      stack.push("expr");
      emit(ch, false);
      continue;
    }

    if (ch === "`") stack.push("template");
    else if ((ch === "'" || ch === '"') && opensLiteral()) {
      stack.push(ch === "'" ? "single" : "double");
    }
    emit(ch, false);
  }

  return { code: codeOut.join(""), text: textOut.join(""), balanced: stack.length === 0 };
}

/**
 * Self-containment, for a react card. The HTML path has always rejected
 * off-origin references; the react path checked nothing, and the compiler
 * cannot help — it only ever sees bare import specifiers, so a `fetch("https://…")`
 * or an `<img src="https://…">` is invisible to it. The iframe is
 * `sandbox="allow-scripts"` without `allow-same-origin`, which makes the card's
 * origin opaque but does **not** block the network: a generated card really can
 * load a remote asset, or post a learner's answers off-box.
 *
 * The wording is lifted verbatim from {@link checkHtml} so the repair complaint
 * a model gets reads identically whichever format it wrote.
 */
function checkSelfContained(text: string, code: string): string[] {
  const problems = new Set<string>();

  for (const m of text.matchAll(URL_ATTRIBUTE)) {
    const value = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim();
    if (value.length === 0 || INLINE_URL.test(value) || INERT_URL.test(value)) continue;
    problems.add(`external reference "${value.slice(0, 80)}" — cards must be self-contained`);
  }

  for (const m of text.matchAll(OFF_ORIGIN_URL)) {
    const value = m[0];
    if (INERT_URL.test(value)) continue;
    problems.add(`external reference "${value.slice(0, 80)}" — cards must be self-contained`);
  }

  if (/@import\b/i.test(text)) {
    problems.add("@import is not available in the sandbox — inline the CSS");
  }
  if (/\burl\(\s*['"]?(?:https?:)?\/\//i.test(text)) {
    problems.add("a CSS url() points off-origin — embed the asset as a data: URI");
  }
  if (/\bimport\s*\(?\s*['"](?:https?:)?\/\//i.test(text)) {
    problems.add("a module import points off-origin — inline the code");
  }
  for (const [pattern, name] of NETWORK_APIS) {
    if (pattern.test(code)) {
      problems.add(`${name} reaches the network — cards must be self-contained`);
    }
  }

  // A card that is off-origin everywhere produces one complaint per URL; five
  // is enough for the model to see the rule without drowning the repair prompt.
  return [...problems].slice(0, 5);
}

/**
 * Everything about a `card.tsx` that can be decided from the source text alone.
 * The other half of the react checks is "it compiles", which only
 * {@link buildAndCheckCard} can answer.
 *
 * These are the same questions the HTML checks asked — does the host get a
 * card, can the session ever end, and is the card self-contained — rewritten
 * for a format where the runtime owns the lifecycle. The card no longer sends
 * `card:ready` (the runtime does, after mounting the default export), so the
 * export *is* the readiness check.
 */
export function checkReactSource(source: string): string[] {
  const problems: string[] = [];
  const scan = scanSource(source);
  // A scan that ended inside a literal mis-parsed something; fall back to the
  // comment-stripped text, which over-matches. Over-matching costs nothing here
  // (a card that merely mentions `complete` passes); under-matching would fail
  // a correct card and burn the one repair round it gets.
  const code = scan.balanced ? scan.code : scan.text;

  if (!DEFAULT_EXPORT.test(code)) {
    problems.push(
      "card.tsx has no default export, so the runtime has no component to " +
        "mount — end the module with `export default function Card() { … }`",
    );
  }
  if (!COMPLETE_REFERENCE.test(code)) {
    problems.push(
      "the card never calls complete(), so the session can never end — take " +
        "`complete` from useCard() and call it (with a grade for srs cards) " +
        "when the learner is done",
    );
  }
  problems.push(...checkSelfContained(scan.text, code));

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
  const problems = checkReactCard(meta, source);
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

/**
 * The static half of the react checks. The **single** place meta and source
 * checks are composed for a react card: {@link checkCard} and
 * {@link buildAndCheckCard} both come through here, so a check added to it
 * cannot end up on a branch nothing reaches.
 */
export function checkReactCard(meta: CardMeta, source: string): string[] {
  return [...checkMeta(meta), ...checkReactSource(source)];
}

/**
 * Format-aware static checks. `meta.format` decides which body is being
 * checked.
 *
 * Nothing in the generation path produces an html card any more — this is the
 * entry point for validating a hand-authored legacy `card.html`, which is why
 * the html branch stays.
 */
export function checkCard(meta: CardMeta, body: string): string[] {
  return meta.format === "react"
    ? checkReactCard(meta, body)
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
 * `card.tsx` + `meta.json`.
 *
 * The compiled bundle is **not** written. `card.tsx` is the source of truth and
 * the registry compiles it on demand into an in-memory, content-hashed cache,
 * so an on-disk `card.js` would be an artifact nothing ever reads — one more
 * file to keep in sync with the source and one more way for a stale bundle to
 * be served. `js` is still required here: it is the caller's proof that the
 * source it is asking to save actually compiled.
 *
 * React only. Legacy `format: "html"` cards are still *served* from disk, but
 * nothing writes one any more — they are hand-authored, and the generation path
 * has had no way to produce one since the react format landed.
 *
 * The caller is responsible for having run the checks — nothing unchecked
 * should reach the disk.
 */
export function saveCard(opts: {
  deckId: string;
  meta: CardMeta;
  /** The `card.tsx` module. */
  source: string;
  /**
   * The compiled bundle from {@link compileCard}. Never written to disk — it is
   * the evidence that `source` builds, which is what makes it safe to save.
   */
  js: string;
  /** Overrides `PATHS.decks`; tests write into a throwaway tree. */
  decksDir?: string;
}): SavedCard {
  const deckId = safeDeckId(opts.deckId);
  const cardsDir = join(opts.decksDir ?? PATHS.decks, deckId, "cards");

  if (!opts.source || !opts.js) {
    throw new LlmError(
      500,
      "card_incomplete",
      "a card needs its card.tsx source, and a successful compile of it, " +
        "before it can be saved",
    );
  }

  let name = slugify(opts.meta.title);
  let dir = join(cardsDir, name);
  for (let n = 2; existsSync(dir) && n < 100; n++) {
    name = `${slugify(opts.meta.title)}-${n}`;
    dir = join(cardsDir, name);
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "card.tsx"), withNewline(opts.source), "utf8");
  writeFileSync(
    join(dir, "meta.json"),
    `${JSON.stringify(opts.meta, null, 2)}\n`,
    "utf8",
  );

  return { cardId: opts.meta.id, deckId, path: `decks/${deckId}/cards/${name}` };
}
