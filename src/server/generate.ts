import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Archetype,
  CardBrief,
  CardGenerator,
  CardMeta,
  DeckPlan,
  Scheduling,
} from "../shared/types";
import { PATHS } from "./paths";
import { getClient, LlmError } from "./llm";
import { loadPrompt } from "./prompts";
import { validateMeta, type CardRegistry } from "./decks";
import { noopTrace, usageDetails, type TraceSpan } from "./telemetry";

/**
 * The two-stage generation pipeline (SPEC §6):
 *
 *   user prompt → brief writer → card brief → card generator → card.html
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

/** Whole cards run 6–20 KB of HTML; the runtime 4k clamp cannot hold one. */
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
    err instanceof Anthropic.APIError &&
    err.status === 400 &&
    pattern.test(err.message)
  );
}

/** Which optional request knobs are still in play for a call. */
interface Knobs {
  effort: boolean;
  thinking: boolean;
}

/**
 * Send a generation call, dropping an optional knob and retrying **once** each
 * if the model rejects it. Model support for `output_config.effort` and for
 * `thinking: { type: "disabled" }` varies by tier and moves between releases; a
 * request-shape mismatch should cost one round trip and a warning, not the
 * whole generation. Each knob can only be dropped once, so this retries at most
 * twice and never loops.
 */
async function sendWithParamFallbacks(
  model: string,
  send: (knobs: Knobs) => Promise<Anthropic.Message>,
): Promise<Anthropic.Message> {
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

function textOf(response: Anthropic.Message): string {
  return response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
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

  let response: Anthropic.Message;
  try {
    response = await sendWithParamFallbacks(model, (knobs) =>
      getClient().messages.create({
        model,
        max_tokens: PLAN_MAX_TOKENS,
        // `format` carries the constrained schema and is never optional here;
        // only `effort` is dropped when a model refuses it.
        output_config: {
          ...(knobs.effort ? { effort: generateEffort() } : {}),
          format: { type: "json_schema", schema: opts.schema },
        },
        ...(knobs.thinking ? { thinking: { type: "disabled" as const } } : {}),
        messages: [{ role: "user", content: opts.prompt }],
      }),
    );
  } catch (err) {
    generation.fail(err);
    generation.end();
    throw err;
  }

  const text = textOf(response);
  generation.end({
    output: text,
    usageDetails: usageDetails(response.usage),
    metadata: { stopReason: response.stop_reason },
  });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new LlmError(
      502,
      response.stop_reason === "max_tokens" ? "plan_truncated" : "plan_unparseable",
      response.stop_reason === "max_tokens"
        ? `The ${opts.what} ran out of output budget (${PLAN_MAX_TOKENS} tokens) ` +
          `before finishing its JSON. Ask for a smaller deck.`
        : `The ${opts.what} did not return usable JSON (stop reason: ` +
          `${response.stop_reason}). Try again, or shorten the prompt.`,
    );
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

/** The seed cards in `decks/` are the few-shot examples — never a copy in the prompt. */
function exampleFor(
  registry: CardRegistry,
  archetype: Archetype,
): { archetype: string; meta: string; html: string } {
  const all = registry.all();
  const match =
    all.find((c) => c.deckId === "demo" && c.meta.archetype === archetype) ??
    all.find((c) => c.meta.archetype === archetype) ??
    all.find((c) => c.deckId === "demo" && c.meta.archetype === "flip") ??
    all[0];

  if (!match) {
    throw new LlmError(
      500,
      "no_example",
      "No seed cards are indexed, so there is no archetype example to show the " +
        "generator. Add the demo deck under decks/demo/cards/ and reindex.",
    );
  }
  return {
    archetype: match.meta.archetype ?? "custom",
    meta: JSON.stringify(match.meta, null, 2),
    html: registry.html(match.id),
  };
}

function repairSection(previousHtml?: string, complaint?: string): string {
  if (!previousHtml) return "";
  return [
    "## 8. Repair request",
    "",
    "This card already exists and needs fixing. What is wrong with it:",
    "",
    complaint && complaint.trim() ? complaint.trim() : "(no detail given)",
    "",
    "The current card, in full:",
    "",
    "```html",
    previousHtml,
    "```",
    "",
  ].join("\n");
}

/** Models like to wrap output in a fence even when told not to. Unwrap defensively. */
export function extractHtml(raw: string): string {
  let text = raw.trim();

  const fence = text.match(/```(?:html)?\s*\n([\s\S]*?)```/i);
  if (fence && /<html[\s>]/i.test(fence[1]!)) text = fence[1]!.trim();

  const start = text.search(/<!doctype html|<html[\s>]/i);
  if (start > 0) text = text.slice(start);

  const end = text.toLowerCase().lastIndexOf("</html>");
  if (end !== -1) text = text.slice(0, end + "</html>".length);

  return text.trim();
}

export async function implementCard(opts: {
  brief: CardBrief;
  registry: CardRegistry;
  previousHtml?: string;
  complaint?: string;
  trace?: TraceSpan;
}): Promise<string> {
  const example = exampleFor(opts.registry, opts.brief.archetype);
  const prompt = loadPrompt("card-generator", {
    brief: JSON.stringify(opts.brief, null, 2),
    exampleArchetype: example.archetype,
    exampleMeta: example.meta,
    exampleHtml: example.html,
    repairRequest: repairSection(opts.previousHtml, opts.complaint),
  });

  const model = generateModelId();
  const generation = (opts.trace ?? noopTrace).generation(
    opts.previousHtml ? "card-fix" : "card-implementation",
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
        ...(opts.complaint ? { complaint: opts.complaint } : {}),
      },
    },
  );

  let response: Anthropic.Message;
  try {
    response = await sendWithParamFallbacks(model, (knobs) =>
      // Streamed, then reassembled: the SDK refuses a non-streaming request
      // whose `max_tokens` could run past its long-request threshold, and a
      // card at full budget on a thinking model is exactly that.
      // `finalMessage()` hands back the same Message the non-streaming call
      // would have returned.
      getClient()
        .messages.stream({
          model,
          max_tokens: implementationMaxTokens(),
          ...(knobs.effort ? { output_config: { effort: generateEffort() } } : {}),
          ...(knobs.thinking ? { thinking: { type: "disabled" as const } } : {}),
          messages: [{ role: "user", content: prompt }],
        })
        .finalMessage(),
    );
  } catch (err) {
    generation.fail(err);
    generation.end();
    throw err;
  }

  const html = extractHtml(textOf(response));
  generation.end({
    output: html || textOf(response),
    usageDetails: usageDetails(response.usage),
    metadata: { stopReason: response.stop_reason, htmlChars: html.length },
  });
  if (response.stop_reason === "max_tokens") {
    throw new LlmError(
      502,
      "card_truncated",
      `The card was cut off at the ${implementationMaxTokens()}-token output ` +
        `budget (${html.length} characters produced). Ask for a simpler card, ` +
        `lower SKILLCARD_GENERATE_EFFORT, or raise SKILLCARD_GENERATE_MAX_TOKENS.`,
    );
  }
  if (!html) {
    throw new LlmError(
      502,
      "empty_card",
      `The generator returned no HTML (stop reason: ${response.stop_reason}).`,
    );
  }
  return html;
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

export function checkCard(meta: CardMeta, html: string): string[] {
  return [...checkMeta(meta), ...checkHtml(html)];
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

/**
 * Write `decks/<deckId>/cards/<card>/{card.html,meta.json}`, creating the deck
 * if it is new. The caller is responsible for having run the static checks —
 * nothing unchecked should reach the disk.
 */
export function saveCard(opts: {
  deckId: string;
  meta: CardMeta;
  html: string;
}): SavedCard {
  const deckId = safeDeckId(opts.deckId);
  const cardsDir = join(PATHS.decks, deckId, "cards");

  let name = slugify(opts.meta.title);
  let dir = join(cardsDir, name);
  for (let n = 2; existsSync(dir) && n < 100; n++) {
    name = `${slugify(opts.meta.title)}-${n}`;
    dir = join(cardsDir, name);
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "card.html"), opts.html, "utf8");
  writeFileSync(
    join(dir, "meta.json"),
    `${JSON.stringify(opts.meta, null, 2)}\n`,
    "utf8",
  );

  return { cardId: opts.meta.id, deckId, path: `decks/${deckId}/cards/${name}` };
}
