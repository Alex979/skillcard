import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import type {
  CardSummary,
  DeckSummary,
  Grade,
  QueueItem,
  QueueMode,
  ResetResponse,
  ReviewRequest,
  ReviewResponse,
} from "../shared/types";
import { GRADES } from "../shared/types";
import type { CardRegistry, IndexedCard } from "./decks";
import { applyReview, getState, isDue, queueSortKey } from "./scheduler";

function summarize(
  db: Database,
  card: IndexedCard,
  now: Date,
): CardSummary {
  const state = getState(db, card.id);
  return {
    id: card.id,
    deckId: card.deckId,
    meta: card.meta,
    dueAt: state?.due_at ?? null,
    lastReviewAt: state?.last_review_at ?? null,
    due: isDue(card.meta, state, now),
  };
}

export function createApi(db: Database, registry: CardRegistry) {
  const api = new Hono();

  // SPEC §5 — deferred to a later milestone; explicitly not implemented in v0.
  const notImplemented = (c: any) =>
    c.json({ error: "not_implemented", message: "Not implemented in v0" }, 501);
  api.all("/llm", notImplemented);
  api.all("/generate", notImplemented);

  api.get("/decks", (c) => {
    const now = new Date();
    const decks: DeckSummary[] = registry.deckIds().map((deckId) => {
      const cards = registry
        .all()
        .filter((card) => card.deckId === deckId)
        .map((card) => summarize(db, card, now))
        .sort((a, b) => a.meta.title.localeCompare(b.meta.title));
      return {
        id: deckId,
        cardCount: cards.length,
        dueCount: cards.filter((card) => card.due).length,
        cards,
      };
    });
    return c.json({ decks, errors: registry.errors });
  });

  /**
   * `mode=practice` queues every schedulable card in the deck regardless of due
   * date, so a deck with nothing due can still be drilled. Reviews are logged
   * and state advances exactly as in a normal session — FSRS handles early
   * reviews natively. `adhoc` cards stay out of both queues (SPEC §4).
   */
  api.get("/queue", (c) => {
    const deck = c.req.query("deck");
    const mode: QueueMode =
      c.req.query("mode") === "practice" ? "practice" : "review";
    const now = new Date();
    const items: QueueItem[] = registry
      .all()
      .filter((card) => (deck ? card.deckId === deck : true))
      .map((card) => ({ card, state: getState(db, card.id) }))
      .filter(({ card, state }) =>
        mode === "practice"
          ? card.meta.scheduling !== "adhoc"
          : isDue(card.meta, state, now),
      )
      .sort((a, b) => {
        const ka = queueSortKey(a.card.meta, a.state);
        const kb = queueSortKey(b.card.meta, b.state);
        return ka[0] - kb[0] || ka[1] - kb[1];
      })
      .map(({ card }) => ({
        ...summarize(db, card, now),
        html: registry.html(card.id),
      }));
    return c.json({ deck: deck ?? null, mode, count: items.length, items });
  });

  api.get("/cards/:id", (c) => {
    const id = c.req.param("id");
    const card = registry.get(id);
    if (!card) return c.json({ error: "not_found" }, 404);
    const item: QueueItem = {
      ...summarize(db, card, new Date()),
      html: registry.html(id),
    };
    return c.json(item);
  });

  api.post("/reviews", async (c) => {
    let body: ReviewRequest;
    try {
      body = (await c.req.json()) as ReviewRequest;
    } catch {
      return c.json({ error: "bad_request", message: "invalid JSON" }, 400);
    }

    const card = registry.get(body?.cardId ?? "");
    if (!card) return c.json({ error: "not_found", message: "unknown cardId" }, 404);

    const grade = body.outcome?.grade;
    if (grade !== undefined && !GRADES.includes(grade)) {
      return c.json(
        { error: "bad_request", message: `grade must be one of ${GRADES.join("|")}` },
        400,
      );
    }
    if (card.meta.scheduling === "srs" && grade === undefined) {
      return c.json(
        { error: "bad_request", message: "srs cards require outcome.grade" },
        400,
      );
    }

    const now = new Date();
    const reviewId = crypto.randomUUID();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO reviews
           (id, card_id, session_id, started_at, completed_at, grade, detail, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        reviewId,
        card.id,
        body.sessionId ?? null,
        body.startedAt ?? now.toISOString(),
        body.completedAt ?? now.toISOString(),
        grade ?? null,
        body.outcome?.detail ?? null,
        body.outcome?.data === undefined ? null : JSON.stringify(body.outcome.data),
      );
      applyReview(db, card.meta, grade as Grade | undefined, now);
    })();

    const state = getState(db, card.id);
    const res: ReviewResponse = {
      ok: true,
      reviewId,
      state: {
        cardId: card.id,
        dueAt: state?.due_at ?? null,
        lastReviewAt: state?.last_review_at ?? null,
        stability: state?.stability ?? null,
        difficulty: state?.difficulty ?? null,
      },
    };
    return c.json(res);
  });

  /**
   * Wipe scheduler state and review history for one deck, putting every card
   * back to "new". Card files on disk are never touched. Whole-deck scope only
   * in v0; a `deck` query param is required so this can't nuke everything by
   * accident.
   */
  api.post("/dev/reset", (c) => {
    const deck = c.req.query("deck");
    if (!deck) {
      return c.json(
        { error: "bad_request", message: "deck query param is required" },
        400,
      );
    }

    const ids = registry
      .all()
      .filter((card) => card.deckId === deck)
      .map((card) => card.id);

    if (ids.length === 0) {
      return c.json(
        { error: "not_found", message: `unknown deck "${deck}"` },
        404,
      );
    }

    const placeholders = ids.map(() => "?").join(",");
    let clearedReviews = 0;
    let clearedState = 0;

    db.transaction(() => {
      clearedReviews = db
        .prepare(`DELETE FROM reviews WHERE card_id IN (${placeholders})`)
        .run(...ids).changes;
      clearedState = db
        .prepare(`DELETE FROM card_state WHERE card_id IN (${placeholders})`)
        .run(...ids).changes;
    })();

    const res: ResetResponse = {
      ok: true,
      deck,
      cards: ids.length,
      clearedState,
      clearedReviews,
    };
    return c.json(res);
  });

  return api;
}
