import type { Database } from "bun:sqlite";
import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card as FsrsCard,
  type Grade as FsrsGrade,
} from "ts-fsrs";
import type { CardMeta, Grade } from "../shared/types";
import type { CardStateRow } from "./db";

const f = fsrs();

/** SPEC §3.5 — our grade vocabulary is FSRS's native rating scale. */
const RATING: Record<Grade, FsrsGrade> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

export function toRating(grade: Grade): FsrsGrade {
  return RATING[grade];
}

export function getState(db: Database, cardId: string): CardStateRow | null {
  return db
    .query<CardStateRow, [string]>("SELECT * FROM card_state WHERE card_id = ?")
    .get(cardId);
}

function rowToFsrsCard(row: CardStateRow): FsrsCard {
  return {
    due: new Date(row.due_at ?? Date.now()),
    stability: row.stability ?? 0,
    difficulty: row.difficulty ?? 0,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state as State,
    last_review: row.last_review_at ? new Date(row.last_review_at) : undefined,
  };
}

function writeState(
  db: Database,
  cardId: string,
  card: Partial<FsrsCard> & { due: Date; last_review?: Date },
) {
  db.prepare(
    `INSERT INTO card_state
       (card_id, stability, difficulty, due_at, last_review_at,
        elapsed_days, scheduled_days, reps, lapses, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(card_id) DO UPDATE SET
       stability = excluded.stability,
       difficulty = excluded.difficulty,
       due_at = excluded.due_at,
       last_review_at = excluded.last_review_at,
       elapsed_days = excluded.elapsed_days,
       scheduled_days = excluded.scheduled_days,
       reps = excluded.reps,
       lapses = excluded.lapses,
       state = excluded.state`,
  ).run(
    cardId,
    card.stability ?? null,
    card.difficulty ?? null,
    card.due.toISOString(),
    (card.last_review ?? new Date()).toISOString(),
    card.elapsed_days ?? 0,
    card.scheduled_days ?? 0,
    card.reps ?? 0,
    card.lapses ?? 0,
    card.state ?? State.New,
  );
}

/**
 * Apply one completed review to a card's scheduler state (SPEC §4).
 *  - srs      → FSRS, driven by the grade
 *  - interval → due `interval.days` after this completion, no grade math
 *  - adhoc    → completion is logged, but the card is never queued
 */
export function applyReview(
  db: Database,
  meta: CardMeta,
  grade: Grade | undefined,
  now: Date,
) {
  if (meta.scheduling === "srs") {
    const prev = getState(db, meta.id);
    const base = prev ? rowToFsrsCard(prev) : createEmptyCard(now);
    // An srs card without a grade should not happen (SPEC §3.3), but a missing
    // grade must not lose the review: treat it as `good`.
    const next = f.next(base, now, toRating(grade ?? "good")).card;
    writeState(db, meta.id, next);
    return;
  }

  if (meta.scheduling === "interval") {
    const days = meta.interval?.days ?? 1;
    const due = new Date(now.getTime() + days * 86_400_000);
    const prev = getState(db, meta.id);
    writeState(db, meta.id, {
      due,
      last_review: now,
      scheduled_days: days,
      reps: (prev?.reps ?? 0) + 1,
      lapses: prev?.lapses ?? 0,
      state: State.Review,
      stability: prev?.stability ?? undefined,
      difficulty: prev?.difficulty ?? undefined,
    });
    return;
  }

  // adhoc: record the completion time only; due_at stays null (never due).
  const prev = getState(db, meta.id);
  db.prepare(
    `INSERT INTO card_state (card_id, due_at, last_review_at, reps, state)
     VALUES (?, NULL, ?, ?, ?)
     ON CONFLICT(card_id) DO UPDATE SET
       due_at = NULL,
       last_review_at = excluded.last_review_at,
       reps = excluded.reps`,
  ).run(meta.id, now.toISOString(), (prev?.reps ?? 0) + 1, State.New);
}

/** Is this card due now? New `srs` cards (no state row) are due immediately. */
export function isDue(
  meta: CardMeta,
  state: CardStateRow | null,
  now: Date,
): boolean {
  if (meta.scheduling === "adhoc") return false;
  if (!state || !state.due_at) return true;
  return new Date(state.due_at).getTime() <= now.getTime();
}

/**
 * Queue sort key (SPEC §4): all due `srs` cards ordered by due date, then due
 * `interval` cards. New cards have no due date and sort to the front.
 */
export function queueSortKey(
  meta: CardMeta,
  state: CardStateRow | null,
): [number, number] {
  const classRank = meta.scheduling === "srs" ? 0 : 1;
  const due = state?.due_at ? new Date(state.due_at).getTime() : 0;
  return [classRank, due];
}
