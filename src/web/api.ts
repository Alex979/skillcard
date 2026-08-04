import type {
  DeckSummary,
  QueueItem,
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

export function getQueue(deck: string) {
  return fetch(`/api/queue?deck=${encodeURIComponent(deck)}`).then((r) =>
    json<{ deck: string | null; count: number; items: QueueItem[] }>(r),
  );
}

export function getCard(id: string) {
  return fetch(`/api/cards/${encodeURIComponent(id)}`).then((r) =>
    json<QueueItem>(r),
  );
}

export function postReview(body: ReviewRequest) {
  return fetch("/api/reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => json<ReviewResponse>(r));
}
