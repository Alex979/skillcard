/**
 * Types shared by the server, the web host, and (informally) card authors.
 * Mirrors docs/SPEC.md §2 and §3.
 */

export type Grade = "again" | "hard" | "good" | "easy";
export const GRADES: Grade[] = ["again", "hard", "good", "easy"];

export type Scheduling = "srs" | "interval" | "adhoc";

export type Archetype =
  | "flip"
  | "choice"
  | "code-challenge"
  | "free-response"
  | "explorable"
  | "custom";

/**
 * How a card is delivered.
 *  - `"html"` — a hand-written `card.html`, self-contained, no build step. The
 *    original format; absent `format` means this.
 *  - `"react"` — a `card.tsx` compiled to `card.js`, mounted by the
 *    `@skillcard/kit` runtime that the host injects around it.
 */
export type CardFormat = "html" | "react";

/** SPEC §2.1 — meta.json on disk. */
export interface CardMeta {
  id: string;
  specVersion: number;
  title: string;
  topic?: string;
  tags?: string[];
  archetype?: Archetype;
  scheduling: Scheduling;
  interval?: { days: number };
  randomized?: boolean;
  grading?: { rubric?: string; enrich?: boolean };
  llm?: { enabled?: boolean };
  createdAt?: string;
  /** Provenance (SPEC §6); `null` for hand-authored cards. */
  generator?: CardGenerator | null;
  /** Delivery format. Absent means `"html"` — `specVersion` stays 1 either way. */
  format?: CardFormat;
  /**
   * Allowlisted third-party libraries the compiled card actually imports, e.g.
   * `["three"]`. Drives which vendor chunks the host injects; omitted or empty
   * when the card only uses react and the kit.
   */
  libs?: string[];
}

/** SPEC §3.3 */
export interface Outcome {
  grade?: Grade;
  detail?: string;
  data?: unknown;
}

/** A card as exposed over the API: meta plus scheduler state. */
export interface CardSummary {
  id: string;
  deckId: string;
  meta: CardMeta;
  dueAt: string | null;
  lastReviewAt: string | null;
  due: boolean;
}

/**
 * `decks/<id>/deck.json` — a deck's own metadata, written by the deck
 * generator and hand-editable afterwards. Optional: a deck with no `deck.json`
 * falls back to a humanized version of its directory name.
 */
export interface DeckMeta {
  title: string;
  /** One line on what the deck is for; shown as marginalia, never required. */
  description?: string;
}

export interface DeckSummary {
  id: string;
  /** From `deck.json`, or humanized from the id when there is none. */
  title: string;
  description?: string;
  cardCount: number;
  dueCount: number;
  /**
   * When the earliest card that is *not* already due comes due, ISO. Absent
   * only when no card is waiting: every card is due now, `adhoc`, or has never
   * been scheduled. It is reported independently of {@link dueCount}, so a deck
   * with one card due now and one due tomorrow carries both — the client
   * decides which to show. Derived from the same state rows the card summaries
   * carry, so it costs nothing extra to report.
   */
  nextDue?: string;
  cards: CardSummary[];
}

/**
 * A queued card plus its body. Exactly one of `html` / `js` is populated,
 * selected by `meta.format` — which is also the field the renderer reads.
 *
 * **Body/error contract.** An item that carries no body MUST carry a non-empty
 * `error`, and an item with `error` set may omit its body. A bodyless item with
 * no `error` would mount as an empty frame that never signals ready and never
 * reports a failure, leaving the learner with no banner and no way past the
 * card — so the server never emits one.
 */
export interface QueueItem extends CardSummary {
  /** `format: "html"` — the complete card document, delivered via `srcdoc`. */
  html?: string;
  /** `format: "react"` — the compiled `card.js`, injected into the host shell. */
  js?: string;
  /**
   * Why this card has no body — a compile failure, a missing file. Present
   * exactly when the body is missing; the host shows it instead of the card.
   */
  error?: string;
}

/**
 * How `/api/queue` picks cards, and how the session behaves (SPEC §5).
 *  - `review`   — only cards that are due (the default). The committed path:
 *                 grade → FSRS update → advance.
 *  - `practice` — every `srs`/`interval` card in the deck, due or not, and
 *                 free-roam: the user can move back/forward and skip cards.
 *                 Completions are logged with `practice: true` but never touch
 *                 scheduler state, so casual re-visits can't distort the
 *                 schedule.
 */
export type QueueMode = "review" | "practice";

/** `POST /api/dev/reset?deck=` — deck-scoped progress wipe. */
export interface ResetResponse {
  ok: true;
  deck: string;
  cards: number;
  clearedState: number;
  clearedReviews: number;
}

export interface ReviewRequest {
  cardId: string;
  sessionId: string;
  startedAt?: string;
  completedAt?: string;
  outcome?: Outcome;
  /**
   * Free-roam practice completion (SPEC §5): the review is logged and flagged,
   * but scheduler state is left exactly as it was.
   */
  practice?: boolean;
}

export interface ReviewResponse {
  ok: true;
  reviewId: string;
  /** True when the review was logged without advancing the scheduler. */
  practice: boolean;
  state: {
    cardId: string;
    dueAt: string | null;
    lastReviewAt: string | null;
    stability: number | null;
    difficulty: number | null;
  };
}

/** SPEC §3.4 — `theme` is a plain CSS-variable map handed to the card. */
export type Theme = Record<string, string>;

/* ------------------------------------------------------------------ */
/* Bridge messages (SPEC §3.3 / §3.4)                                  */
/* Wire format: { type, payload } — see docs/SPEC.md clarifications.    */
/* ------------------------------------------------------------------ */

export interface BridgeMessage<T = unknown> {
  type: string;
  payload?: T;
}

export type CardToHost =
  | BridgeMessage<undefined> // card:ready
  | { type: "card:complete"; payload?: { outcome?: Outcome } }
  | { type: "card:progress"; payload?: { note?: string } }
  | { type: "card:error"; payload?: { message?: string } };

export interface HostInitPayload {
  sessionId: string;
  seed: number;
  theme: Theme;
  meta: CardMeta;
}

/**
 * `host:theme` — the palette again, because it changed (SPEC §3.4).
 *
 * Sent whenever the host flips Paper ↔ Lamplight under a mounted card, so the
 * one-shot palette in `host:init` cannot go stale. Additive: a card that
 * ignores it keeps the palette it was born with.
 */
export interface HostThemePayload {
  theme: Theme;
}

/* ------------------------------------------------------------------ */
/* Host services (SPEC §3.6)                                           */
/* ------------------------------------------------------------------ */

/** `POST /api/llm` request body. `maxTokens` is a hint; the server caps it. */
export interface LlmRequestBody {
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  system?: string;
  maxTokens?: number;
}

/** `POST /api/grade` — the card id identifies the rubric, server-side. */
export interface GradeRequest {
  cardId: string;
  answer: string;
}

export type Verdict = "right" | "close" | "wrong";

export interface GradeResponse {
  verdict: Verdict;
  feedback: string;
  cardId: string;
  model: string;
}

/** SPEC §3.5 — AI verdict → scheduler grade. */
export const VERDICT_GRADE: Record<Verdict, Grade> = {
  right: "good",
  close: "hard",
  wrong: "again",
};

/* ------------------------------------------------------------------ */
/* Card generation (SPEC §6)                                           */
/* ------------------------------------------------------------------ */

/**
 * The planning artifact produced by the brief writer and consumed by the card
 * generator. Persisted with the card in `meta.generator.brief`, so a saved card
 * carries both the prompt that conceived it and the brief that specified it.
 *
 * Every field is required on the wire: the brief comes back through a
 * constrained JSON schema, and optional fields are far less reliable under
 * constrained decoding than "" / 0 / false sentinels.
 */
export interface CardBrief {
  title: string;
  objective: string;
  archetype: Archetype;
  scheduling: Scheduling;
  topic: string;
  tags: string[];
  interactionSpec: string;
  /** Grading rubric for `free-response` cards; "" when the card is not AI-graded. */
  rubric: string;
  /** What varies per review, derived from the host seed; "" for a static card. */
  randomization: string;
  /** Card needs the raw `llm` service at review time. */
  llm: boolean;
  /** Only meaningful when `scheduling === "interval"`. */
  intervalDays: number;
}

/** Provenance stored at `meta.generator` for generated cards (SPEC §6). */
export interface CardGenerator {
  userPrompt: string;
  brief: CardBrief;
  model: string;
  createdAt: string;
}

/** A deck plan from the deck orchestrator. */
export interface DeckPlan {
  deckId: string;
  deckTitle: string;
  rationale: string;
  cards: CardBrief[];
}

/** `POST /api/generate` — preview a single card. Nothing is saved. */
export interface GenerateRequest {
  deckId: string;
  prompt: string;
}

/**
 * `POST /api/generate/fix` — re-run only the implementation stage.
 *
 * `source` is the `card.tsx` being repaired. Generation only ever produces
 * react cards, so that is the only body a fix can be asked for.
 */
export interface FixRequest {
  brief: CardBrief;
  source: string;
  complaint: string;
}

/**
 * `POST /api/generate/keep` — persist a previewed card.
 *
 * The bundle is never sent: `source` is recompiled server-side so what lands on
 * disk is provably the build of what was validated.
 */
export interface KeepRequest {
  deckId: string;
  brief: CardBrief;
  meta: CardMeta;
  /** The `card.tsx` to compile and save — the only body a card is kept as. */
  source: string;
  userPrompt: string;
}

/** `POST /api/generate/deck` — plan and auto-save a whole deck. */
export interface GenerateDeckRequest {
  prompt: string;
  deckId?: string;
}

/** Stages a generation run passes through, in order. */
export type GenerateStage = "brief" | "implementation" | "checks" | "save";

/** `stage` SSE event: the server's progress narration. */
export interface StageEvent {
  stage: GenerateStage;
  status: "start" | "done" | "retry";
  detail?: string;
}

/** `result` SSE event from `/api/generate` and `/api/generate/fix`. */
export interface GenerateResult {
  brief: CardBrief;
  meta: CardMeta;
  model: string;
  /** Non-fatal notes, e.g. "repaired one failed check automatically". */
  warnings: string[];
  /** The model-authored `card.tsx`. */
  source: string;
  /** The compiled `card.js` the preview renders. */
  js: string;
}

/** One card's fate in a deck build. */
export interface DeckCardResult {
  index: number;
  title: string;
  status: "ok" | "failed";
  cardId?: string;
  error?: string;
}

/** `card` SSE event from `/api/generate/deck` — a card entering or leaving the queue. */
export interface DeckCardProgress extends Omit<DeckCardResult, "status"> {
  status: "start" | "ok" | "failed";
}

/** `done` SSE event from `/api/generate/deck`. */
export interface DeckBuildSummary {
  deckId: string;
  saved: number;
  failed: number;
  results: DeckCardResult[];
}
