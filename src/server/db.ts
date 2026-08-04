import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { PATHS } from "./paths";

/**
 * SPEC §4.1. `cards` is a rebuildable index of what is on disk; `card_state`
 * and `reviews` are real state and are never dropped by a rescan.
 */
export function openDb(path: string = PATHS.db): Database {
  mkdirSync(PATHS.data, { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = OFF;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS cards (
      id          TEXT PRIMARY KEY,
      deck_id     TEXT NOT NULL,
      path        TEXT NOT NULL,
      scheduling  TEXT NOT NULL,
      created_at  TEXT
    );

    -- FSRS scheduler state. Columns beyond the SPEC §4.1 sketch are the rest of
    -- the FSRS card record, which the algorithm needs to be round-tripped.
    CREATE TABLE IF NOT EXISTS card_state (
      card_id         TEXT PRIMARY KEY,
      stability       REAL,
      difficulty      REAL,
      due_at          TEXT,
      last_review_at  TEXT,
      elapsed_days    REAL NOT NULL DEFAULT 0,
      scheduled_days  REAL NOT NULL DEFAULT 0,
      reps            INTEGER NOT NULL DEFAULT 0,
      lapses          INTEGER NOT NULL DEFAULT 0,
      state           INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id            TEXT PRIMARY KEY,
      card_id       TEXT NOT NULL,
      session_id    TEXT,
      started_at    TEXT,
      completed_at  TEXT,
      grade         TEXT,
      detail        TEXT,
      data_json     TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_cards_deck ON cards(deck_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_card ON reviews(card_id);
  `);

  return db;
}

export interface CardRow {
  id: string;
  deck_id: string;
  path: string;
  scheduling: string;
  created_at: string | null;
}

export interface CardStateRow {
  card_id: string;
  stability: number | null;
  difficulty: number | null;
  due_at: string | null;
  last_review_at: string | null;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  state: number;
}
