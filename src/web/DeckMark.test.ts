/**
 * `bun test src/web/DeckMark.test.ts`
 *
 * The marks are generated geometry, which fails in ways a type-checker cannot
 * see: a hash whose low bits barely move gives every deck the same plant, and
 * one bad division puts a leaf ten screens away. These are the properties the
 * design actually depends on.
 */
import { describe, expect, test } from "bun:test";
import { buildMark, type Mark } from "./DeckMark";

/** The decks the plates in docs/design.md were drawn for. */
const PLATE_DECKS = [
  "unity-game-dev-foundations",
  "spanish-subjunctive",
  "demo",
  "anatomy-hand",
];

const IDS = [
  ...PLATE_DECKS,
  "typescript-types",
  "chess-openings",
  "kanji-n5",
  "music-theory-intervals",
  "cellular-respiration",
  "linear-algebra",
  "rust-ownership",
  "bird-calls",
];

const numbers = (mark: Mark): number[] =>
  mark.shapes.flatMap((s) =>
    s.k === "circle"
      ? [s.c[0], s.c[1], s.r]
      : (s.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number),
  );

describe("buildMark", () => {
  test("is a pure function of the deck id", () => {
    for (const id of IDS) {
      expect(buildMark(id)).toEqual(buildMark(id));
      expect(buildMark(id, true)).toEqual(buildMark(id, true));
    }
  });

  test("gives the four plate decks four different families", () => {
    const families = PLATE_DECKS.map((id) => buildMark(id).family);
    expect(new Set(families).size).toBe(4);
  });

  test("spreads ids across all four families", () => {
    const families = new Set(IDS.map((id) => buildMark(id).family));
    expect(families.size).toBe(4);
  });

  test("every coordinate is a finite number", () => {
    for (const id of IDS) {
      for (const tiny of [false, true]) {
        const bad = numbers(buildMark(id, tiny)).filter(
          (n) => !Number.isFinite(n),
        );
        expect(bad).toEqual([]);
      }
    }
  });

  test("shelf marks stay inside the plate; cover marks may bleed", () => {
    for (const id of IDS) {
      const { extent } = buildMark(id, true);
      expect(extent.x0).toBeGreaterThanOrEqual(-0.01);
      expect(extent.y0).toBeGreaterThanOrEqual(-0.01);
      expect(extent.x1).toBeLessThanOrEqual(100.01);
      expect(extent.y1).toBeLessThanOrEqual(124.01);
    }
    // The cover mark is anchored past the sheet corner on purpose — it should
    // still be a plant, not a speck: it has to fill most of the plate.
    for (const id of IDS) {
      const { extent } = buildMark(id);
      expect(extent.x1 - extent.x0).toBeGreaterThan(45);
      expect(extent.y1 - extent.y0).toBeGreaterThan(70);
    }
  });

  test("drops detail at shelf size", () => {
    for (const id of IDS) {
      expect(buildMark(id, true).shapes.length).toBeLessThan(
        buildMark(id).shapes.length,
      );
    }
  });
});
