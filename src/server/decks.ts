import {
  readdirSync,
  readFileSync,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, isAbsolute, join, relative } from "node:path";
import type { Database } from "bun:sqlite";
import type { CardMeta, DeckMeta, Scheduling } from "../shared/types";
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
 * Read and validate one card directory.
 *
 * A card is indexed when its metadata is valid and its **source** is present:
 * `card.tsx` for `format: "react"`, `card.html` otherwise. There is no build
 * artifact to look for — the registry compiles `card.tsx` in memory, on demand.
 *
 * @throws with a message naming what is wrong; callers decide whether that is
 * one line of a scan report or a hard failure.
 */
export function readCard(
  deckId: string,
  dir: string,
  label = `${deckId}/${dir.split(/[\\/]/).pop()}`,
): IndexedCard {
  const metaPath = join(dir, "meta.json");
  if (!existsSync(metaPath)) throw new Error("missing meta.json");
  const meta = validateMeta(JSON.parse(readFileSync(metaPath, "utf8")), label);
  const body = bodyFileFor(meta);
  if (!existsSync(join(dir, body))) throw new Error(`missing ${body}`);
  return {
    id: meta.id,
    deckId,
    dir,
    path: relative(PATHS.root, dir).split("\\").join("/"),
    meta,
  };
}

/* ------------------------------------------------------------------ */
/* deck.json — the deck's own metadata                                 */
/* ------------------------------------------------------------------ */

/** `unity-game-dev-foundations` → `Unity game dev foundations`. */
export function humanizeDeckId(deckId: string): string {
  const words = deckId.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (words.length === 0) return deckId;
  return words[0]!.toUpperCase() + words.slice(1);
}

/**
 * Read `decks/<deck>/deck.json`.
 *
 * The file is optional and entirely advisory: a deck with no `deck.json`, an
 * unreadable one, or one carrying junk still lists — it just gets a title
 * humanized from its directory name. Nothing about a deck's *cards* depends on
 * it, so a malformed one must never cost the learner a deck.
 *
 * Read fresh on every call rather than cached at scan time, for the same reason
 * `card.html` is: hand-editing a title should not need a restart, and the file
 * is a few dozen bytes.
 */
export function readDeckMeta(decksDir: string, deckId: string): DeckMeta {
  const fallback: DeckMeta = { title: humanizeDeckId(deckId) };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(decksDir, deckId, "deck.json"), "utf8"));
  } catch {
    return fallback;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fallback;
  }
  const { title, description } = raw as Partial<DeckMeta>;
  const meta: DeckMeta = {
    title:
      typeof title === "string" && title.trim().length > 0
        ? title.trim()
        : fallback.title,
  };
  if (typeof description === "string" && description.trim().length > 0) {
    meta.description = description.trim();
  }
  return meta;
}

/**
 * Write `decks/<deck>/deck.json` — but never over one that already exists.
 *
 * The generator names a deck once, when it creates it; a title the user has
 * since edited by hand outranks anything a later build would write.
 *
 * @returns whether the file was written.
 */
export function writeDeckMeta(
  decksDir: string,
  deckId: string,
  meta: DeckMeta,
): boolean {
  const dir = join(decksDir, deckId);
  const file = join(dir, "deck.json");
  if (existsSync(file)) return false;
  const body: DeckMeta = { title: meta.title };
  if (meta.description) body.description = meta.description;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  return true;
}

/**
 * Walk `decks/<deck>/cards/<card>/` and parse every meta.json found.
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
      try {
        cards.push(readCard(deckId, dir, `${deckId}/${cardEntry.name}`));
      } catch (err) {
        errors.push(`${deckId}/${cardEntry.name}: ${(err as Error).message}`);
      }
    }
  }
  return { cards, errors };
}

/**
 * Write one card's index row. `created_at` is preserved on conflict, so
 * re-indexing an existing card never rewrites its history.
 */
function upsertCard(db: Database, card: IndexedCard): void {
  db.prepare(
    `INSERT INTO cards (id, deck_id, path, scheduling, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       deck_id = excluded.deck_id,
       path = excluded.path,
       scheduling = excluded.scheduling,
       created_at = COALESCE(cards.created_at, excluded.created_at)`,
  ).run(
    card.id,
    card.deckId,
    card.path,
    card.meta.scheduling,
    card.meta.createdAt ?? new Date().toISOString(),
  );
}

/**
 * Rebuild the `cards` index from disk. `card_state` and `reviews` rows are
 * keyed by card id and deliberately left untouched, so rescanning never loses
 * scheduling history (SPEC §4.1).
 */
export function reindex(db: Database, decksDir: string = PATHS.decks) {
  const { cards, errors } = scanDecks(decksDir);

  db.transaction(() => {
    for (const c of cards) upsertCard(db, c);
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

/** A compiled card, plus the source hash it was compiled from. */
interface CachedBundle {
  hash: string;
  bundle: CardBundle;
}

/** What {@link CardRegistry.bundle} hands back: the script, and what it needs. */
export interface CardBundle {
  /** The compiled `card.js` text. */
  js: string;
  /** Allowlisted libraries the source actually imports, e.g. `["three"]`. */
  libs: string[];
}

function hashSource(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

/** In-memory registry of the last scan. meta.json on disk stays authoritative. */
export class CardRegistry {
  private byId = new Map<string, IndexedCard>();
  /**
   * Compiled bundles, keyed by card id and validated against a hash of the
   * `card.tsx` text they were built from. Nothing is written to disk: `decks/`
   * may be read-only, and a content hash is both race-free (unlike an mtime
   * comparison, which can be beaten by an edit landing mid-compile) and
   * clone-safe (unlike checkout timestamps).
   */
  private compiled = new Map<string, CachedBundle>();
  /** One in-flight compile per card, so concurrent requests build it once. */
  private building = new Map<string, InFlight>();
  /** Scan failures from the last reindex. */
  private scanErrors: string[] = [];
  /** Compile failures, one per card id — replaced on failure, dropped on success. */
  private buildErrors = new Map<string, string>();

  constructor(
    private db: Database,
    /**
     * Overrides `PATHS.decks`; tests point this at a throwaway tree. Readable
     * so that code which *writes* into the tree (the deck generator naming a
     * new deck) can write where this registry will look, rather than where
     * `PATHS` happens to point.
     */
    readonly decksDir: string = PATHS.decks,
  ) {}

  /**
   * Everything currently wrong with the deck tree: scan failures first, then
   * one line per card that will not compile. A card that compiles again drops
   * off this list by itself — no reindex needed.
   */
  get errors(): string[] {
    return [...this.scanErrors, ...this.buildErrors.values()];
  }

  refresh() {
    const { cards, errors } = reindex(this.db, this.decksDir);
    this.byId = new Map(cards.map((c) => [c.id, c]));
    this.scanErrors = errors;
    // Cached bundles stay valid across a rescan — they are keyed by content,
    // not by index generation — but nothing should be kept for a card that is
    // no longer there. In-flight builds are deliberately *not* cleared:
    // dropping them lets a concurrent request start a second build of the same
    // card, and the first one's cleanup then evicts the second.
    for (const id of this.compiled.keys()) {
      if (!this.byId.has(id)) this.compiled.delete(id);
    }
    this.buildErrors.clear();
    return { count: cards.length, errors };
  }

  /**
   * Index exactly one card directory, without touching any other card.
   *
   * This is the save path's counterpart to {@link refresh}: writing one card
   * should not cost a synchronous re-read of every `meta.json` in the tree.
   * In-flight builds and every other card's cached bundle are left alone.
   *
   * @param deckId the deck the card belongs to.
   * @param cardDir the card directory: an absolute path, or a directory name.
   *   A relative path is reduced to its last segment and resolved under this
   *   registry's own decks dir, so `SavedCard.path`
   *   (`decks/<deck>/cards/<name>`) can be handed over as-is and still works
   *   when `decksDir` is a test override.
   * @returns the newly indexed card.
   * @throws when meta.json is missing or invalid, or the body file is absent.
   */
  registerCard(deckId: string, cardDir: string): IndexedCard {
    let dir = cardDir;
    if (!isAbsolute(cardDir)) {
      // Both halves become directory names, so neither may walk anywhere.
      const name = basename(cardDir);
      if (!/^[A-Za-z0-9_-]+$/.test(deckId) || !/^[A-Za-z0-9_-]+$/.test(name)) {
        throw new Error(
          `registerCard: "${deckId}/${name}" is not a legal card location`,
        );
      }
      dir = join(this.decksDir, deckId, "cards", name);
    }
    const card = readCard(deckId, dir);
    upsertCard(this.db, card);
    this.byId.set(card.id, card);
    // A card that was previously broken is no longer known to be: its next
    // read compiles it, and the cached bundle (if any) is content-keyed, so a
    // rewritten source misses the cache on its own.
    this.buildErrors.delete(card.id);
    return card;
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

  /** One deck's `deck.json`, or a title humanized from its id — see {@link readDeckMeta}. */
  deckMeta(deckId: string): DeckMeta {
    return readDeckMeta(this.decksDir, deckId);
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
   * A react card's compiled bundle, plus the libraries it needs.
   *
   * The bundle is a pure function of `card.tsx`, so it is cached in memory
   * against a hash of that text and never written to disk: hand-editing a card
   * is still "save the `.tsx`, reload the card", but a read no longer dirties
   * the working tree (or 500s on a read-only `decks/` mount), and no clock
   * comparison decides whether the cache is stale.
   *
   * `libs` is derived output, not metadata: only the compiler knows which
   * allowlisted libraries a module really imports, so it is reported here and
   * served with the card instead of being written back into `meta.json`.
   *
   * Compilation failures are recorded on {@link errors} (where scan failures
   * surface too) and rethrown, so a broken card is visible in `/api/decks`
   * rather than silently absent — and a card that compiles again clears its own
   * entry.
   */
  async bundle(id: string): Promise<CardBundle> {
    const card = this.require(id);
    if (card.meta.format !== "react") {
      throw new Error(`card ${id} is not a \`format: "react"\` card`);
    }

    let source: string;
    try {
      source = await readFile(join(card.dir, "card.tsx"), "utf8");
    } catch (err) {
      this.buildErrors.set(card.id, `${card.path}: ${(err as Error).message}`);
      throw err;
    }
    const hash = hashSource(source);

    const cached = this.compiled.get(id);
    if (cached?.hash === hash) return cached.bundle;

    // An in-flight build of *this same source* is shared; one started from an
    // older source is left to finish on its own and a fresh build begins.
    const inFlight = this.building.get(id);
    if (inFlight?.hash === hash) return inFlight.promise;

    const record: InFlight = { hash, promise: undefined as never };
    record.promise = this.rebuild(card, source, hash).finally(() => {
      // Identity check, not a bare delete: a `refresh()` or a newer build may
      // already have replaced this entry, and evicting *that* would let a
      // third build start for the same card.
      if (this.building.get(id) === record) this.building.delete(id);
    });
    this.building.set(id, record);
    return record.promise;
  }

  /** The compiled `card.js` text on its own — see {@link bundle}. */
  async js(id: string): Promise<string> {
    return (await this.bundle(id)).js;
  }

  private async rebuild(
    card: IndexedCard,
    source: string,
    hash: string,
  ): Promise<CardBundle> {
    try {
      const compiled = await compileCard(source);
      const bundle: CardBundle = { js: compiled.js, libs: compiled.libs };
      this.compiled.set(card.id, { hash, bundle });
      this.buildErrors.delete(card.id);
      console.log(`[skillcard] compiled ${card.path}/card.tsx`);
      return bundle;
    } catch (err) {
      // One entry per card, replaced each time: a card that is edited ten times
      // into ten different failures is still one line in `/api/decks`.
      this.buildErrors.set(card.id, `${card.path}: ${(err as Error).message}`);
      throw err;
    }
  }
}

/** A compile that has not settled yet, tagged with the source hash it is building. */
interface InFlight {
  hash: string;
  promise: Promise<CardBundle>;
}
