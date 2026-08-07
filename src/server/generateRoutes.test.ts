/**
 * `bun test src/server/generateRoutes.test.ts`
 *
 * The deck's marginalia is cut out of the orchestrator's rationale exactly
 * once: `deck.json` is written when the deck is created and never rewritten, so
 * a sentence cut in the wrong place is on the shelf for good.
 */
import { describe, expect, test } from "bun:test";
import { deckDescription } from "./generateRoutes";

describe("deckDescription", () => {
  test("keeps the first sentence and drops the rest", () => {
    expect(
      deckDescription("Ten cards, easiest first. Physics comes last."),
    ).toBe("Ten cards, easiest first.");
  });

  test("does not cut at an abbreviation mid-sentence", () => {
    expect(
      deckDescription(
        "Cards 1-3 cover vectors, e.g. dot products. Cards 4-6 cover physics.",
      ),
    ).toBe("Cards 1-3 cover vectors, e.g. dot products.");
    expect(
      deckDescription("The deck starts with Dr. Knuth. Then it moves on."),
    ).toBe("The deck starts with Dr. Knuth.");
    expect(
      deckDescription("Recursion vs. iteration, i.e. the trade-off. Then trees."),
    ).toBe("Recursion vs. iteration, i.e. the trade-off.");
  });

  test("an initial is not a sentence end", () => {
    expect(deckDescription("Built around J. S. Bach. Fugues follow.")).toBe(
      "Built around J. S. Bach.",
    );
  });

  test("a rationale with no sentence end is kept whole", () => {
    expect(deckDescription("Ten cards, easiest first")).toBe(
      "Ten cards, easiest first",
    );
  });

  test("? and ! end a sentence too", () => {
    expect(deckDescription("Why does it work? Card 2 answers that.")).toBe(
      "Why does it work?",
    );
  });

  test("a first sentence over 200 characters is no subtitle at all", () => {
    const long = `${"word ".repeat(45).trim()}. Short second.`;
    expect(long.indexOf(".")).toBeGreaterThan(200);
    expect(deckDescription(long)).toBeUndefined();
    expect(deckDescription("   ")).toBeUndefined();
  });

  test("exactly 200 characters still passes", () => {
    const line = `${"a".repeat(199)}.`;
    expect(deckDescription(`${line} And more.`)).toBe(line);
  });
});
