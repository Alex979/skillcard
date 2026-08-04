import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Database } from "bun:sqlite";
import type { CardMeta, Scheduling } from "../shared/types";
import { PATHS } from "./paths";

export interface IndexedCard {
  id: string;
  deckId: string;
  /** Absolute path to the card directory. */
  dir: string;
  /** Path relative to the project root, as stored in `cards.path`. */
  path: string;
  meta: CardMeta;
}

const SCHEDULING: Scheduling[] = ["srs", "interval", "adhoc"];

export function validateMeta(raw: unknown, where: string): CardMeta {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`${where}: meta.json must be an object`);
  }
  const m = raw as Partial<CardMeta>;
  if (typeof m.id !== "string" || m.id.length === 0) {
    throw new Error(`${where}: meta.json is missing a string "id"`);
  }
  if (typeof m.title !== "string") {
    throw new Error(`${where}: meta.json is missing a string "title"`);
  }
  if (!SCHEDULING.includes(m.scheduling as Scheduling)) {
    throw new Error(
      `${where}: meta.json "scheduling" must be one of ${SCHEDULING.join(" | ")}`,
    );
  }
  if (m.scheduling === "interval" && typeof m.interval?.days !== "number") {
    throw new Error(`${where}: scheduling "interval" requires interval.days`);
  }
  if (typeof m.specVersion !== "number") m.specVersion = 1;
  return m as CardMeta;
}

/** Walk `decks/<deck>/cards/<card>/` and parse every meta.json found. */
export function scanDecks(decksDir: string = PATHS.decks): {
  cards: IndexedCard[];
  errors: string[];
} {
  const cards: IndexedCard[] = [];
  const errors: string[] = [];
  if (!existsSync(decksDir)) return { cards, errors };

  for (const deckEntry of readdirSync(decksDir, { withFileTypes: true })) {
    if (!deckEntry.isDirectory()) continue;
    const deckId = deckEntry.name;
    const cardsDir = join(decksDir, deckId, "cards");
    if (!existsSync(cardsDir) || !statSync(cardsDir).isDirectory()) continue;

    for (const cardEntry of readdirSync(cardsDir, { withFileTypes: true })) {
      if (!cardEntry.isDirectory()) continue;
      const dir = join(cardsDir, cardEntry.name);
      const metaPath = join(dir, "meta.json");
      const htmlPath = join(dir, "card.html");
      try {
        if (!existsSync(metaPath)) throw new Error("missing meta.json");
        if (!existsSync(htmlPath)) throw new Error("missing card.html");
        const meta = validateMeta(
          JSON.parse(readFileSync(metaPath, "utf8")),
          `${deckId}/${cardEntry.name}`,
        );
        cards.push({
          id: meta.id,
          deckId,
          dir,
          path: relative(PATHS.root, dir).split("\\").join("/"),
          meta,
        });
      } catch (err) {
        errors.push(`${deckId}/${cardEntry.name}: ${(err as Error).message}`);
      }
    }
  }
  return { cards, errors };
}

/**
 * Rebuild the `cards` index from disk. `card_state` and `reviews` rows are
 * keyed by card id and deliberately left untouched, so rescanning never loses
 * scheduling history (SPEC §4.1).
 */
export function reindex(db: Database, decksDir: string = PATHS.decks) {
  const { cards, errors } = scanDecks(decksDir);

  const upsert = db.prepare(
    `INSERT INTO cards (id, deck_id, path, scheduling, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       deck_id = excluded.deck_id,
       path = excluded.path,
       scheduling = excluded.scheduling,
       created_at = COALESCE(cards.created_at, excluded.created_at)`,
  );

  db.transaction(() => {
    for (const c of cards) {
      upsert.run(
        c.id,
        c.deckId,
        c.path,
        c.meta.scheduling,
        c.meta.createdAt ?? new Date().toISOString(),
      );
    }
    // Drop index rows for cards that no longer exist on disk. State survives.
    const keep = cards.map((c) => c.id);
    if (keep.length === 0) {
      db.exec("DELETE FROM cards");
    } else {
      const placeholders = keep.map(() => "?").join(",");
      db.prepare(`DELETE FROM cards WHERE id NOT IN (${placeholders})`).run(
        ...keep,
      );
    }
  })();

  return { cards, errors };
}

/** In-memory registry of the last scan. meta.json on disk stays authoritative. */
export class CardRegistry {
  private byId = new Map<string, IndexedCard>();
  errors: string[] = [];

  constructor(private db: Database) {}

  refresh() {
    const { cards, errors } = reindex(this.db);
    this.byId = new Map(cards.map((c) => [c.id, c]));
    this.errors = errors;
    return { count: cards.length, errors };
  }

  all(): IndexedCard[] {
    return [...this.byId.values()];
  }

  get(id: string): IndexedCard | undefined {
    return this.byId.get(id);
  }

  deckIds(): string[] {
    return [...new Set(this.all().map((c) => c.deckId))].sort();
  }

  /** Card HTML is read fresh from disk so hand-edits need no restart. */
  html(id: string): string {
    const card = this.byId.get(id);
    if (!card) throw new Error(`unknown card ${id}`);
    return readFileSync(join(card.dir, "card.html"), "utf8");
  }
}
