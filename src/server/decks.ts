import {
  readdirSync,
  readFileSync,
  existsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import type { Database } from "bun:sqlite";
import type { CardMeta, Scheduling } from "../shared/types";
import { PATHS } from "./paths";
import { compileCard } from "./cardBuild";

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

/** The file that has to exist next to a `meta.json`, given its format. */
export function bodyFileFor(meta: CardMeta): "card.tsx" | "card.html" {
  return meta.format === "react" ? "card.tsx" : "card.html";
}

/**
 * Walk `decks/<deck>/cards/<card>/` and parse every meta.json found.
 *
 * A card is indexed when its metadata is valid and its **source** is present:
 * `card.tsx` for `format: "react"`, `card.html` otherwise. `card.js` is
 * deliberately not required — it is a build artifact, and the registry rebuilds
 * it on demand, so a card whose compiled bundle was never committed (or was
 * deleted) is still a perfectly good card.
 */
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
      try {
        if (!existsSync(metaPath)) throw new Error("missing meta.json");
        const meta = validateMeta(
          JSON.parse(readFileSync(metaPath, "utf8")),
          `${deckId}/${cardEntry.name}`,
        );
        const body = bodyFileFor(meta);
        if (!existsSync(join(dir, body))) throw new Error(`missing ${body}`);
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

/** Last-modified time in ms, or `null` when the file is not there. */
function mtime(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** In-memory registry of the last scan. meta.json on disk stays authoritative. */
export class CardRegistry {
  private byId = new Map<string, IndexedCard>();
  /** One in-flight compile per card, so concurrent requests build it once. */
  private building = new Map<string, Promise<string>>();
  errors: string[] = [];

  constructor(
    private db: Database,
    /** Overrides `PATHS.decks`; tests point this at a throwaway tree. */
    private decksDir: string = PATHS.decks,
  ) {}

  refresh() {
    const { cards, errors } = reindex(this.db, this.decksDir);
    this.byId = new Map(cards.map((c) => [c.id, c]));
    this.errors = errors;
    this.building.clear();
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

  private require(id: string): IndexedCard {
    const card = this.byId.get(id);
    if (!card) throw new Error(`unknown card ${id}`);
    return card;
  }

  /** Card HTML is read fresh from disk so hand-edits need no restart. */
  html(id: string): string {
    return readFileSync(join(this.require(id).dir, "card.html"), "utf8");
  }

  /** A react card's `card.tsx`, read fresh from disk for the same reason. */
  source(id: string): string {
    return readFileSync(join(this.require(id).dir, "card.tsx"), "utf8");
  }

  /**
   * A react card's compiled bundle.
   *
   * `card.js` is a cache, not a source: whenever it is missing or older than
   * `card.tsx`, the source is rebuilt and the artifact rewritten. That is what
   * makes hand-editing a card work — save the `.tsx`, reload the card, done —
   * and what lets a card ship without its build output.
   *
   * Compilation failures are recorded on {@link errors} (where scan failures
   * surface too) and rethrown, so a broken card is visible in `/api/decks`
   * rather than silently absent.
   */
  js(id: string): Promise<string> {
    const card = this.require(id);
    if (card.meta.format !== "react") {
      return Promise.reject(
        new Error(`card ${id} is not a \`format: "react"\` card`),
      );
    }

    const sourcePath = join(card.dir, "card.tsx");
    const builtPath = join(card.dir, "card.js");
    const builtAt = mtime(builtPath);
    const sourceAt = mtime(sourcePath);
    if (builtAt !== null && sourceAt !== null && builtAt >= sourceAt) {
      return Promise.resolve(readFileSync(builtPath, "utf8"));
    }

    let pending = this.building.get(id);
    if (!pending) {
      pending = this.rebuild(card, sourcePath, builtPath).finally(() => {
        this.building.delete(id);
      });
      this.building.set(id, pending);
    }
    return pending;
  }

  private async rebuild(
    card: IndexedCard,
    sourcePath: string,
    builtPath: string,
  ): Promise<string> {
    try {
      const compiled = await compileCard(readFileSync(sourcePath, "utf8"));
      writeFileSync(builtPath, `${compiled.js.replace(/\n$/, "")}\n`, "utf8");
      this.syncLibs(card, compiled.libs);
      console.log(`[skillcard] compiled ${card.path}/card.tsx`);
      return compiled.js;
    } catch (err) {
      const problem = `${card.path}: ${(err as Error).message}`;
      if (!this.errors.includes(problem)) this.errors.push(problem);
      throw err;
    }
  }

  /**
   * Keep `meta.libs` honest after a rebuild. The compiler is the only thing
   * that knows which allowlisted libraries a card really imports, and the host
   * injects vendor chunks from `meta.libs` — so a hand-edit that adds `three`
   * has to move the metadata with it, or the card boots without the library it
   * just started importing.
   */
  private syncLibs(card: IndexedCard, libs: string[]): void {
    const current = card.meta.libs ?? [];
    if (current.join(",") === libs.join(",")) return;

    if (libs.length > 0) card.meta.libs = libs;
    else delete card.meta.libs;
    writeFileSync(
      join(card.dir, "meta.json"),
      `${JSON.stringify(card.meta, null, 2)}\n`,
      "utf8",
    );
    console.log(
      `[skillcard] ${card.path}: meta.libs → [${libs.join(", ")}] (from card.tsx)`,
    );
  }
}
