/**
 * `bun test src/server/decks.test.ts`
 *
 * `deck.json` is advisory metadata: the library reads a deck's title from it,
 * but a deck's *cards* do not depend on it at all. What matters is that a
 * missing, unreadable or junk file costs a title and nothing else — a deck must
 * never disappear because someone left a trailing comma in it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CardRegistry,
  humanizeDeckId,
  readDeckMeta,
  writeDeckMeta,
} from "./decks";

const root = mkdtempSync(join(tmpdir(), "skillcard-decks-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Create `decks/<id>/` with the given raw `deck.json` body (if any). */
function deck(id: string, body?: string): string {
  mkdirSync(join(root, id), { recursive: true });
  if (body !== undefined)
    writeFileSync(join(root, id, "deck.json"), body, "utf8");
  return id;
}

describe("readDeckMeta", () => {
  test("reads title and description from deck.json", () => {
    deck(
      "real",
      '{"title":"Unity Game Dev Foundations","description":"Physics first."}',
    );
    expect(readDeckMeta(root, "real")).toEqual({
      title: "Unity Game Dev Foundations",
      description: "Physics first.",
    });
  });

  test("omits an empty or non-string description", () => {
    deck("bare", '{"title":"Bare","description":"   "}');
    expect(readDeckMeta(root, "bare")).toEqual({ title: "Bare" });
    deck("numeric", '{"title":"Numeric","description":7}');
    expect(readDeckMeta(root, "numeric")).toEqual({ title: "Numeric" });
  });

  test("falls back to the humanized id when there is no deck.json", () => {
    deck("spanish-subjunctive-triggers");
    expect(readDeckMeta(root, "spanish-subjunctive-triggers")).toEqual({
      title: "Spanish subjunctive triggers",
    });
  });

  test("falls back rather than throwing on malformed JSON", () => {
    deck("broken", "{ not json at all ");
    expect(readDeckMeta(root, "broken")).toEqual({ title: "Broken" });
  });

  test("falls back when the file is the wrong shape or has no usable title", () => {
    deck("arr", '["nope"]');
    expect(readDeckMeta(root, "arr")).toEqual({ title: "Arr" });
    deck("null-deck", "null");
    expect(readDeckMeta(root, "null-deck")).toEqual({ title: "Null deck" });
    deck("untitled_deck", '{"title":"   "}');
    expect(readDeckMeta(root, "untitled_deck")).toEqual({
      title: "Untitled deck",
    });
    deck("wrong-type", '{"title":42}');
    expect(readDeckMeta(root, "wrong-type")).toEqual({ title: "Wrong type" });
  });
});

describe("writeDeckMeta", () => {
  test("writes a deck.json the reader round-trips", () => {
    expect(
      writeDeckMeta(root, "fresh", {
        title: "Fresh Deck",
        description: "A line.",
      }),
    ).toBe(true);
    expect(readDeckMeta(root, "fresh")).toEqual({
      title: "Fresh Deck",
      description: "A line.",
    });
    expect(readFileSync(join(root, "fresh", "deck.json"), "utf8")).toEndWith(
      "\n",
    );
  });

  test("never overwrites a title someone has already edited", () => {
    deck("owned", '{"title":"Mine"}');
    expect(writeDeckMeta(root, "owned", { title: "Generated" })).toBe(false);
    expect(readDeckMeta(root, "owned")).toEqual({ title: "Mine" });
  });

  /**
   * The generation path writes `deck.json` for a deck it has just built and the
   * library reads it back through the registry. Writing against `PATHS.decks`
   * while the registry reads its own `decksDir` lands the file where nothing
   * looks for it, so the write target is pinned to the registry here.
   */
  test("a registry reads back what was written to its own decksDir", () => {
    const registry = new CardRegistry(new Database(":memory:"), root);
    expect(registry.decksDir).toBe(root);
    writeDeckMeta(registry.decksDir, "generated", {
      title: "Generated Deck",
      description: "Written by the deck builder.",
    });
    expect(registry.deckMeta("generated")).toEqual({
      title: "Generated Deck",
      description: "Written by the deck builder.",
    });
  });
});

describe("humanizeDeckId", () => {
  test("kebab and snake ids become one sentence-case line", () => {
    expect(humanizeDeckId("unity-game-dev-foundations")).toBe(
      "Unity game dev foundations",
    );
    expect(humanizeDeckId("_scratch__pad")).toBe("Scratch pad");
    expect(humanizeDeckId("demo")).toBe("Demo");
  });
});
