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
 * Break any leg and nothing fails loudly. Drop a *name* and the card renders
 * with an unset custom property — an invalid value at computed-value time,
 * which paints as transparent or inherited. Drift a *value* and it is worse
 * than that: everything renders, in last season's palette, only in the places
 * the live document was not consulted. These tests are that missing compiler,
 * on both counts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BASE_CSS } from "../kit/runtime/styles";
import { CARD_THEME, TOKENS } from "./theme";

const HOST_CSS = readFileSync(
  new URL("./styles.css", import.meta.url),
  "utf8",
);

/* ------------------------------------------------------------------ */
/* Reading the values, not just the names                              */
/* ------------------------------------------------------------------ */

/**
 * Comparing CSS text to a TypeScript string literal only works if formatting is
 * not part of the comparison: `styles.css` writes its `color-mix()` calls over
 * five lines, `theme.ts` writes the same value on one.
 */
function norm(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
}

const NO_COMMENTS = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the first block opened by `selector`, comments stripped. */
function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`no "${selector} {" block`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("\n}", open);
  return NO_COMMENTS(css.slice(open + 1, close));
}

/** `--name: value;` pairs declared directly in a block body. */
function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/^\s*(--[a-z0-9-]+):([^;]+);/gm)) {
    out.set(m[1]!, norm(m[2]!));
  }
  return out;
}

/**
 * Substitute `var(--x)` until nothing is left to substitute — the same thing
 * the browser does at computed-value time, which is what `readCardTheme()`
 * actually reads back off the live document.
 */
function resolve(value: string, vars: Map<string, string>): string {
  let out = value;
  for (let depth = 0; depth < 10 && out.includes("var("); depth += 1) {
    out = out.replace(/var\((--[a-z0-9-]+)\)/g, (whole, name: string) => {
      const seen = vars.get(name);
      if (seen === undefined) throw new Error(`${name} is declared nowhere`);
      return seen;
    });
  }
  if (out.includes("var(")) throw new Error(`cyclic var() in "${value}"`);
  return norm(out);
}

const PALETTE = declarations(block(HOST_CSS, ":root"));
const DARK = declarations(block(HOST_CSS, '[data-theme="dark"]'));
const SEMANTIC = declarations(block(HOST_CSS, "@theme static inline"));

/** Every host variable, resolved to a literal, in one theme. */
function hostValues(dark: boolean): Map<string, string> {
  const vars = new Map([
    ...PALETTE,
    ...(dark ? DARK : new Map<string, string>()),
    ...SEMANTIC,
  ]);
  const out = new Map<string, string>();
  for (const [name, value] of vars) out.set(name, resolve(value, vars));
  return out;
}

const PAPER_VALUES = hostValues(false);
const DARK_VALUES = hostValues(true);

/** What `BASE_CSS`'s own `:root` fallback block declares, by name. */
const BASE_VALUES = declarations(block(BASE_CSS, ":root"));

/**
 * The tokens that are deliberately the same in both themes: shape, type and
 * motion do not change when the lamp goes on. Everything else is colour or
 * material, and a colour that reads identically under Lamplight is the exact
 * symptom of a token missing from the `[data-theme="dark"]` block.
 */
const THEME_INVARIANT = new Set([
  "--radius-card",
  "--radius-btn",
  "--radius-row",
  "--font-display",
  "--font-sans",
  "--font-mono",
  "--ease",
  "--dur",
  "--dur-press",
]);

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

  /**
   * The name-level checks above only prove the three legs talk about the same
   * tokens. This one proves they agree on what the tokens *are*: a hex edited
   * in `styles.css` and nowhere else used to pass every test in this file while
   * the card fallbacks quietly served the old palette.
   */
  test("styles.css, theme.ts and BASE_CSS agree on the Paper values", () => {
    for (const [cardVar, hostVar] of TOKENS) {
      const resolved = PAPER_VALUES.get(hostVar);
      expect(
        resolved,
        `${hostVar} (behind ${cardVar}) is not declared in styles.css`,
      ).toBeDefined();
      expect(
        norm(CARD_THEME[cardVar]!),
        `${cardVar}: theme.ts FALLBACK has drifted from ${hostVar} in styles.css`,
      ).toBe(resolved!);
      expect(
        norm(BASE_VALUES.get(cardVar)!),
        `${cardVar}: the BASE_CSS :root fallback has drifted from styles.css`,
      ).toBe(resolved!);
    }
  });

  test("every theme-varying token is re-declared under Lamplight", () => {
    for (const [cardVar, hostVar] of TOKENS) {
      const same = PAPER_VALUES.get(hostVar) === DARK_VALUES.get(hostVar);
      expect(
        same,
        THEME_INVARIANT.has(hostVar)
          ? `${hostVar} (behind ${cardVar}) is meant to be identical in both themes`
          : `${hostVar} (behind ${cardVar}) resolves the same under Lamplight — ` +
            `is it, or a --pal-* it reads, missing from the [data-theme="dark"] block?`,
      ).toBe(THEME_INVARIANT.has(hostVar));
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
