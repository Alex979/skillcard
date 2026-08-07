/**
 * `bun test src/web/theme.test.ts`
 *
 * The `--sc-*` palette is a three-way contract with no compiler behind it:
 *
 *  1. `src/kit/runtime/styles.ts` (`BASE_CSS`) *uses* the variables, and
 *     declares a `:root` fallback for the case where `host:init` never lands.
 *  2. `src/web/theme.ts` maps each one onto a host variable (`TOKENS`) and
 *     mirrors the Paper value (`CARD_THEME`).
 *  3. `src/web/styles.css` is where those host variables actually exist.
 *
 * Break any leg and nothing fails loudly: the card just renders with an unset
 * custom property — an invalid value at computed-value time, which paints as
 * transparent or inherited. These tests are that missing compiler.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BASE_CSS } from "../kit/runtime/styles";
import { CARD_THEME, TOKENS } from "./theme";

const HOST_CSS = readFileSync(
  new URL("./styles.css", import.meta.url),
  "utf8",
);

/** Every `--sc-*` name `BASE_CSS` reads through `var()`. */
const used = new Set(
  [...BASE_CSS.matchAll(/var\((--sc-[a-z0-9-]+)/g)].map((m) => m[1]!),
);

/** The names `BASE_CSS` declares in its own `:root` fallback block. */
const declared = new Set(
  [...(BASE_CSS.match(/:root \{[\s\S]*?\n\}/) ?? [""])[0]!.matchAll(
    /^\s{2}(--sc-[a-z0-9-]+):/gm,
  )].map((m) => m[1]!),
);

const mapped = new Set(TOKENS.map(([cardVar]) => cardVar));

describe("the --sc-* token map", () => {
  test("BASE_CSS reads something", () => {
    expect(used.size).toBeGreaterThan(20);
    expect(declared.size).toBeGreaterThan(20);
  });

  test("every variable BASE_CSS uses is handed to the card", () => {
    for (const name of used) {
      expect(mapped, `${name} is used by BASE_CSS but not in TOKENS`).toContain(
        name,
      );
      expect(
        Object.keys(CARD_THEME),
        `${name} is used by BASE_CSS but has no fallback`,
      ).toContain(name);
    }
  });

  test("BASE_CSS's own :root fallback covers the same names", () => {
    expect([...declared].sort()).toEqual([...mapped].sort());
  });

  test("TOKENS and the fallback describe the same palette", () => {
    expect([...mapped].sort()).toEqual(Object.keys(CARD_THEME).sort());
  });

  test("every host variable TOKENS reads is declared in styles.css", () => {
    for (const [cardVar, hostVar] of TOKENS) {
      expect(
        HOST_CSS.includes(`${hostVar}:`),
        `${hostVar} (behind ${cardVar}) is not declared in styles.css`,
      ).toBe(true);
    }
  });

  test("the fonts BASE_CSS asks for are the ones styles.css serves", () => {
    const faces = [...BASE_CSS.matchAll(/url\("(\/fonts\/[^"]+)"\)/g)].map(
      (m) => m[1]!,
    );
    expect(faces.length).toBe(14);
    for (const href of faces) {
      expect(
        HOST_CSS.includes(`url("${href}")`),
        `${href} is not one of the subsets styles.css declares`,
      ).toBe(true);
    }
  });
});
