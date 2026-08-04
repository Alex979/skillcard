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
  generator?: { model?: string; prompt?: string } | null;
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

export interface DeckSummary {
  id: string;
  cardCount: number;
  dueCount: number;
  cards: CardSummary[];
}

export interface QueueItem extends CardSummary {
  html: string;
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
