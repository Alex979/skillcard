import type { Theme } from "../shared/types";

/**
 * The `theme` handed to every card in `host:init` (SPEC §3.4): a small map of
 * CSS variable names to values. Cards are expected to consume these instead of
 * hard-coding colors, so a deck looks like one product.
 */
export const CARD_THEME: Theme = {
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
