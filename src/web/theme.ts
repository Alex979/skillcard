import type { Theme } from "../shared/types";

/**
 * The `theme` handed to every card in `host:init` (SPEC §3.4): a small map of
 * CSS variable names to values. Cards are expected to consume these instead of
 * hard-coding colors, so a deck looks like one product.
 *
 * The values are *derived* from the Tailwind `@theme` tokens in `styles.css`,
 * which Tailwind emits as real CSS variables on :root — one palette for the
 * host app and the cards. `FALLBACK` mirrors those tokens for the case where
 * the stylesheet has not been applied yet (or there is no DOM at all).
 */
const TOKENS: Array<[cardVar: string, hostVar: string]> = [
  ["--sc-bg", "--color-card-bg"],
  ["--sc-surface", "--color-card-surface"],
  ["--sc-surface-alt", "--color-card-surface-alt"],
  ["--sc-border", "--color-card-border"],
  ["--sc-fg", "--color-fg"],
  ["--sc-muted", "--color-muted"],
  ["--sc-accent", "--color-accent"],
  ["--sc-accent-fg", "--color-accent-fg"],
  ["--sc-success", "--color-success"],
  ["--sc-danger", "--color-danger"],
  ["--sc-radius", "--radius-card"],
  ["--sc-font", "--font-sans"],
  ["--sc-font-mono", "--font-mono"],
];

/** Mirrors the `@theme` block in styles.css. */
const FALLBACK: Theme = {
  "--sc-bg": "#12131a",
  "--sc-surface": "#1b1d27",
  "--sc-surface-alt": "#232634",
  "--sc-border": "#31344a",
  "--sc-fg": "#eceef7",
  "--sc-muted": "#9aa0b8",
  "--sc-accent": "#7c8cff",
  "--sc-accent-fg": "#0d0f16",
  "--sc-success": "#4ec9a0",
  "--sc-danger": "#ff7b81",
  "--sc-radius": "12px",
  "--sc-font":
    "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  "--sc-font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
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
