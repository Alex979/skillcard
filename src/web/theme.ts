import { useCallback, useEffect, useState } from "react";
import type { Theme } from "../shared/types";

/**
 * The `theme` handed to every card in `host:init`, and again in `host:theme`
 * whenever the host flips Paper ↔ Lamplight (SPEC §3.4): a small map of CSS
 * variable names to values. Cards are expected to consume these instead of
 * hard-coding colors, so a deck looks like one product.
 *
 * The values are *derived* from the Tailwind `@theme` tokens in `styles.css`,
 * which Tailwind emits as real CSS variables on :root — one palette for the
 * host app and the cards. Because those tokens are declared `inline` against
 * the `--pal-*` palette, reading them back here picks up whichever theme is
 * currently active (Paper or Lamplight). `FALLBACK` mirrors the Paper values
 * for the case where the stylesheet has not been applied yet (or there is no
 * DOM at all).
 */
export const TOKENS: Array<[cardVar: string, hostVar: string]> = [
  // ink & paper — the card ramp, one step lighter than the chrome
  ["--sc-bg", "--color-card-bg"],
  ["--sc-surface", "--color-card-surface"],
  ["--sc-surface-alt", "--color-card-surface-alt"],
  ["--sc-border", "--color-card-border"],
  ["--sc-border-strong", "--color-card-border-strong"],
  ["--sc-fg", "--color-fg"],
  ["--sc-muted", "--color-muted"],

  // duotone
  ["--sc-accent", "--color-accent"],
  ["--sc-accent-hover", "--color-accent-hover"],
  ["--sc-accent-fg", "--color-accent-fg"],
  ["--sc-success", "--color-success"],
  ["--sc-success-deep", "--color-success-deep"],
  ["--sc-danger", "--color-danger"],

  // tints and washes, pre-mixed per theme (a card is never told which theme
  // it is in, and the mix percentages differ between Paper and Lamplight)
  ["--sc-tint-moss", "--card-tint-moss"],
  ["--sc-tint-moss-hi", "--card-tint-moss-hi"],
  ["--sc-tint-ink", "--card-tint-ink"],
  ["--sc-tint-ink-hi", "--card-tint-ink-hi"],
  ["--sc-tint-danger", "--card-tint-danger"],
  ["--sc-wash-moss", "--card-wash-moss"],
  ["--sc-wash-danger", "--card-wash-danger"],
  ["--sc-wash-ink", "--card-wash-ink"],

  // material — the letterpress impression and the button's resting shadow
  ["--sc-shadow-btn", "--shadow-btn"],
  ["--sc-press", "--press"],
  ["--sc-press-deep", "--press-deep"],

  // shape
  ["--sc-radius", "--radius-card"],
  ["--sc-radius-btn", "--radius-btn"],
  ["--sc-radius-row", "--radius-row"],

  // type
  ["--sc-font-display", "--font-display"],
  ["--sc-font", "--font-sans"],
  ["--sc-font-mono", "--font-mono"],

  // motion
  ["--sc-ease", "--ease"],
  ["--sc-dur", "--dur"],
  ["--sc-dur-press", "--dur-press"],
];

/** Mirrors the Paper (light) palette in styles.css. */
const FALLBACK: Theme = {
  "--sc-bg": "#faf6ec",
  "--sc-surface": "#fffcf3",
  "--sc-surface-alt": "#f0e9da",
  "--sc-border": "#ded3bf",
  "--sc-border-strong": "#c5b79b",
  "--sc-fg": "#2a2029",
  "--sc-muted": "#7d7280",

  "--sc-accent": "#5a3260",
  "--sc-accent-hover": "#6e4275",
  "--sc-accent-fg": "#f6f1e7",
  "--sc-success": "#6e7f4d",
  "--sc-success-deep": "#55663a",
  "--sc-danger": "#a84a38",

  "--sc-tint-moss": "color-mix(in srgb, #6e7f4d 10%, #fffcf3)",
  "--sc-tint-moss-hi": "color-mix(in srgb, #6e7f4d 15%, #fffcf3)",
  "--sc-tint-ink": "color-mix(in srgb, #5a3260 7%, #fffcf3)",
  "--sc-tint-ink-hi": "color-mix(in srgb, #5a3260 12%, #fffcf3)",
  "--sc-tint-danger": "color-mix(in srgb, #a84a38 10%, #fffcf3)",
  "--sc-wash-moss": "color-mix(in srgb, #6e7f4d 7%, transparent)",
  "--sc-wash-danger": "color-mix(in srgb, #a84a38 7%, transparent)",
  "--sc-wash-ink": "color-mix(in srgb, #5a3260 8%, transparent)",

  "--sc-shadow-btn": "0 1px 2px rgb(42 32 41 / 0.1)",
  "--sc-press": "inset 0 1px 2px rgb(42 32 41 / 0.16)",
  "--sc-press-deep": "inset 0 1px 3px rgb(20 12 20 / 0.3)",

  "--sc-radius": "10px",
  "--sc-radius-btn": "7px",
  "--sc-radius-row": "8px",

  // The card frame is an opaque origin, but it is *not* offline: an
  // `about:srcdoc` document inherits the host's base URL, so the `@font-face`
  // rules in BASE_CSS can pull the self-hosted woff2 files from `/fonts/*`.
  // The stacks below are still the fallback while those are in flight.
  "--sc-font-display": '"Fraunces", Georgia, "Times New Roman", serif',
  "--sc-font":
    '"Work Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  "--sc-font-mono":
    '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',

  "--sc-ease": "cubic-bezier(0.22, 0.61, 0.36, 1)",
  "--sc-dur": "180ms",
  "--sc-dur-press": "120ms",
};

/** Read the live host palette and map it onto the card-facing `--sc-*` names. */
export function readCardTheme(): Theme {
  if (typeof document === "undefined") return { ...FALLBACK };

  const styles = getComputedStyle(document.documentElement);
  const theme: Theme = {};
  for (const [cardVar, hostVar] of TOKENS) {
    const value = styles.getPropertyValue(hostVar).trim();
    theme[cardVar] = value || FALLBACK[cardVar]!;
  }
  return theme;
}

/** Static snapshot, for callers that cannot read the DOM. */
export const CARD_THEME: Theme = FALLBACK;

/* ------------------------------------------------------------------ */
/* Host theme state — Paper (default) / Lamplight                      */
/* ------------------------------------------------------------------ */

export type ThemeName = "light" | "dark";

/** Shared with the pre-paint script in index.html — change both together. */
const STORAGE_KEY = "skillcard-theme";

function currentTheme(): ThemeName {
  if (typeof document === "undefined") return "light";
  return document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

/**
 * Reads the theme the inline bootstrap script already applied, and writes any
 * change back to both the document and localStorage. React never owns the
 * first paint here — that would flash Paper on every dark-theme reload.
 */
export function useTheme(): [ThemeName, () => void] {
  const [theme, setTheme] = useState<ThemeName>(currentTheme);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* private mode, quota, disabled storage — the theme still applies */
    }
  }, [theme]);

  const toggle = useCallback(
    () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    [],
  );

  return [theme, toggle];
}
