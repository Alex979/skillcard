import type {
  DeckSummary,
  QueueItem,
  QueueMode,
  ResetResponse,
  ReviewRequest,
  ReviewResponse,
} from "../shared/types";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? ` — ${text}` : ""}`);
  }
  return (await res.json()) as T;
}

export function getDecks() {
  return fetch("/api/decks").then((r) =>
    json<{ decks: DeckSummary[]; errors: string[] }>(r),
  );
}

/**
 * `mode: "practice"` queues every schedulable card in the deck regardless of
 * its due date, so a finished deck can still be drilled free-roam (SPEC §5).
 */
export function getQueue(deck: string, mode: QueueMode = "review") {
  const params = new URLSearchParams({ deck });
  if (mode !== "review") params.set("mode", mode);
  return fetch(`/api/queue?${params.toString()}`).then((r) =>
    json<{
      deck: string | null;
      mode: QueueMode;
      count: number;
      items: QueueItem[];
    }>(r),
  );
}

export function getCard(id: string) {
  return fetch(`/api/cards/${encodeURIComponent(id)}`).then((r) =>
    json<QueueItem>(r),
  );
}

/**
 * Log a completed card session. `practice: true` records the review without
 * advancing the scheduler (SPEC §5).
 */
export function postReview(body: ReviewRequest) {
  return fetch("/api/reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => json<ReviewResponse>(r));
}

/** Wipe scheduler state and review history for a whole deck. */
export function resetDeck(deck: string) {
  return fetch(`/api/dev/reset?deck=${encodeURIComponent(deck)}`, {
    method: "POST",
  }).then((r) => json<ResetResponse>(r));
}
