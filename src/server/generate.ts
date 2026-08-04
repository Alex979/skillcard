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

/**
 * The two-stage generation pipeline (SPEC §6):
 *
 *   user prompt → brief writer → card brief → card generator → card.html
 *
 * Generation resolves its own model (`SKILLCARD_GENERATE_MODEL`, default
 * `claude-sonnet-5`) and its own output budget, separate from the runtime `llm`
 * and `grade` services — a whole card does not fit inside their 4k clamp.
 *
 * `meta.json` is *derived from the brief* server-side rather than asked of the
 * model. The brief already carries every field §2.1 needs (archetype,
 * scheduling, rubric, llm), so generating it deterministically removes an
 * entire class of malformed-metadata failures and leaves the model with one
 * job: the widget.
 */

export const DEFAULT_GENERATE_MODEL = "claude-sonnet-5";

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

/** Planning calls produce prose, not documents — but a ten-card deck plan is long. */
const PLAN_MAX_TOKENS = 12000;

/**
 * Whether the implementation stage should ask for extended thinking to be
 * **off** (SPEC §6 model policy). `max_tokens` caps thinking *plus* output, and
 * the whole budget is needed for the document: with adaptive thinking left on —
 * the default on Sonnet 5 — a big card can spend the entire budget reasoning
 * and return no HTML at all. There is no middle setting to reach for; the
 * per-request thinking token budget was removed on the current generation, so
 * thinking is either off or unbounded within `max_tokens`.
 *
 * Two models refuse to turn it off: **Fable and Mythos always think**, and an
 * explicit `thinking: { type: "disabled" }` is a 400 for them at any effort, so
 * the parameter has to be omitted entirely. They get extra `max_tokens`
 * headroom instead (see {@link implementationMaxTokens}). Opus accepts
 * `disabled` at effort high and below, which is what an unset effort means.
 *
 * `SKILLCARD_GENERATE_THINKING` overrides the model check for anything this
 * list has not caught up with yet: `disabled` always sends `disabled`,
 * `default` never sends the parameter at all. `implementCard` also self-heals
 * once if the model rejects the parameter outright.
 */
export function disablesThinking(model: string = generateModelId()): boolean {
  const override = process.env.SKILLCARD_GENERATE_THINKING?.trim().toLowerCase();
  if (override === "disabled") return true;
  if (override === "default") return false;
  return !/^claude-(fable|mythos)/i.test(model);
}

/**
 * The implementation budget. When thinking cannot be turned off it comes out of
 * the same cap as the card, so that path gets headroom on top of the SPEC §6
 * budget rather than a truncated document.
 */
function implementationMaxTokens(thinkingDisabled: boolean): number {
  const budget = generateMaxTokens();
  return thinkingDisabled ? budget : Math.min(budget + 8000, 32000);
}

/** A 400 that names `thinking` — i.e. this model will not accept the parameter. */
function rejectsThinkingParam(err: unknown): boolean {
  return (
    err instanceof Anthropic.APIError &&
    err.status === 400 &&
    /thinking/i.test(err.message)
  );
}

/** Hard ceiling on cards per deck build (SPEC §6, v0). */
export const MAX_DECK_CARDS = 10;

export function generateModelId(): string {
  const fromEnv = process.env.SKILLCARD_GENERATE_MODEL?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_GENERATE_MODEL;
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
}): Promise<T> {
  const response = await getClient().messages.create({
    model: generateModelId(),
    max_tokens: PLAN_MAX_TOKENS,
    output_config: { format: { type: "json_schema", schema: opts.schema } },
    messages: [{ role: "user", content: opts.prompt }],
  });

  const text = textOf(response);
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
  });
  return normalizeBrief(raw);
}

/* ------------------------------------------------------------------ */
/* Deck orchestration (journey 2)                                      */
/* ------------------------------------------------------------------ */

export async function planDeck(opts: {
  userPrompt: string;
  deckId?: string;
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

  // The planning stages are where this model gets to think; the implementation
  // stage transcribes an already-decided design, so it asks for thinking off
  // wherever the model allows it (see `disablesThinking`).
  const call = (thinkingDisabled: boolean) =>
    getClient().messages.create({
      model,
      max_tokens: implementationMaxTokens(thinkingDisabled),
      ...(thinkingDisabled ? { thinking: { type: "disabled" as const } } : {}),
      messages: [{ role: "user", content: prompt }],
    });

  let thinkingDisabled = disablesThinking(model);
  let response: Anthropic.Message;
  try {
    response = await call(thinkingDisabled);
  } catch (err) {
    // A model this build has never heard of may refuse to have thinking turned
    // off. Retry once with the parameter omitted rather than failing the whole
    // generation over a request-shape mismatch.
    if (!thinkingDisabled || !rejectsThinkingParam(err)) throw err;
    console.warn(
      `[skillcard] ${model} rejected thinking:{type:"disabled"} — retrying with ` +
        `thinking on and extra max_tokens. Set SKILLCARD_GENERATE_THINKING=default ` +
        `to skip this round trip. (${(err as Error).message})`,
    );
    thinkingDisabled = false;
    response = await call(false);
  }

  const html = extractHtml(textOf(response));
  if (response.stop_reason === "max_tokens") {
    throw new LlmError(
      502,
      "card_truncated",
      `The card was cut off at the ${implementationMaxTokens(thinkingDisabled)}-token ` +
        `output budget (${html.length} characters produced). Ask for a simpler ` +
        `card, or raise SKILLCARD_GENERATE_MAX_TOKENS.`,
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
