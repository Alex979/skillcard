/**
 * The one stylesheet every react card gets, injected by `__SC_BOOT` before the
 * card mounts. This is the card half of "The Atelier" (docs/design.md): the
 * same paper, ink and botanical duotone as the host, printed inside the frame.
 *
 * Three rules govern everything here:
 *
 *  1. **Only `var(--sc-*)` for colour, radius, type, shadow and motion.** The
 *     `:root` block is a fallback mirroring `src/web/theme.ts`; the real values
 *     arrive in `host:init` — and again in `host:theme` every time the host
 *     flips Paper ↔ Lamplight — and are written onto `:root` as inline
 *     properties, which win. That is how a card follows a theme change without
 *     ever being told which theme it is in.
 *  2. **No Tailwind.** The card frame is an opaque origin, so there is no
 *     stylesheet for it to load — this string is it.
 *  3. **No grain.** The host paints one fixed, full-viewport grain overlay that
 *     composites *over* the iframe, and the session sheet adds its half-strength
 *     pass on top of the frame. A third layer inside the card would only muddy
 *     the type.
 */

/* ------------------------------------------------------------------ */
/* Fonts                                                               */
/* ------------------------------------------------------------------ */

/**
 * The frame is sandboxed without `allow-same-origin`, so it runs in an opaque
 * origin — but an `about:srcdoc` document still inherits the *base URL* of the
 * document that embedded it. `/fonts/…` therefore resolves against the host's
 * own origin, which serves the same woff2 subsets `styles.css` uses.
 *
 * Font fetches are always CORS-mode, and an opaque origin sends `Origin: null`,
 * so both font paths answer with `Access-Control-Allow-Origin: *` — Vite's dev
 * middleware (vite.config.ts) and the Hono static route (src/server/index.ts).
 * `font-display: swap` plus the system fallbacks in `--sc-font*` mean a card
 * never waits on any of this: if the fetch is slow, blocked or fails outright,
 * the card renders in the fallback stack and swaps in later, or not at all.
 */
const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, " +
  "U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, " +
  "U+2212, U+2215, U+FEFF, U+FFFD";

const LATIN_EXT =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, " +
  "U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, " +
  "U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF";

/** family, style, weight, file stem — one entry per subset pair. */
const FACES: Array<[family: string, style: string, weight: string, stem: string]> = [
  ["Fraunces", "normal", "300 700", "fraunces-var-roman"],
  ["Fraunces", "italic", "300 700", "fraunces-var-italic"],
  ["Work Sans", "normal", "300 700", "work-sans-var-roman"],
  ["Work Sans", "italic", "300 700", "work-sans-var-italic"],
  ["IBM Plex Mono", "normal", "400", "ibm-plex-mono-400-roman"],
  ["IBM Plex Mono", "italic", "400", "ibm-plex-mono-400-italic"],
  ["IBM Plex Mono", "normal", "500", "ibm-plex-mono-500-roman"],
];

const FONT_CSS = FACES.flatMap(([family, style, weight, stem]) =>
  (
    [
      ["latin-ext", LATIN_EXT],
      ["latin", LATIN],
    ] as const
  ).map(
    ([subset, range]) =>
      `@font-face {\n` +
      `  font-family: "${family}";\n` +
      `  font-style: ${style};\n` +
      `  font-weight: ${weight};\n` +
      `  font-display: swap;\n` +
      `  src: url("/fonts/${stem}-${subset}.woff2") format("woff2");\n` +
      `  unicode-range: ${range};\n` +
      `}`,
  ),
).join("\n");

/* ------------------------------------------------------------------ */
/* The stylesheet                                                      */
/* ------------------------------------------------------------------ */

export const BASE_CSS =
  FONT_CSS +
  `
/* Mirrors the Paper palette in src/web/theme.ts. host:init overrides all of it. */
:root {
  --sc-bg: #faf6ec;
  --sc-surface: #fffcf3;
  --sc-surface-alt: #f0e9da;
  --sc-border: #ded3bf;
  --sc-border-strong: #c5b79b;
  --sc-fg: #2a2029;
  --sc-muted: #7d7280;

  --sc-accent: #5a3260;
  --sc-accent-hover: #6e4275;
  --sc-accent-fg: #f6f1e7;
  --sc-success: #6e7f4d;
  --sc-success-deep: #55663a;
  --sc-danger: #a84a38;

  --sc-tint-moss: color-mix(in srgb, #6e7f4d 10%, #fffcf3);
  --sc-tint-moss-hi: color-mix(in srgb, #6e7f4d 15%, #fffcf3);
  --sc-tint-ink: color-mix(in srgb, #5a3260 7%, #fffcf3);
  --sc-tint-ink-hi: color-mix(in srgb, #5a3260 12%, #fffcf3);
  --sc-tint-danger: color-mix(in srgb, #a84a38 10%, #fffcf3);
  --sc-wash-moss: color-mix(in srgb, #6e7f4d 7%, transparent);
  --sc-wash-danger: color-mix(in srgb, #a84a38 7%, transparent);
  --sc-wash-ink: color-mix(in srgb, #5a3260 8%, transparent);

  --sc-shadow-btn: 0 1px 2px rgb(42 32 41 / 0.1);
  --sc-press: inset 0 1px 2px rgb(42 32 41 / 0.16);
  --sc-press-deep: inset 0 1px 3px rgb(20 12 20 / 0.3);

  --sc-radius: 10px;
  --sc-radius-btn: 7px;
  --sc-radius-row: 8px;

  --sc-font-display: "Fraunces", Georgia, "Times New Roman", serif;
  --sc-font: "Work Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --sc-font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  --sc-ease: cubic-bezier(0.22, 0.61, 0.36, 1);
  --sc-dur: 180ms;
  --sc-dur-press: 120ms;
}

* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  background: var(--sc-bg);
  color: var(--sc-fg);
  font-family: var(--sc-font);
  font-size: 16px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  display: flex;
}
#sc-root { display: flex; flex: 1; min-width: 0; }
[hidden] { display: none !important; }

/* Non-negotiable in both themes (docs/design.md §4.5). */
:focus-visible { outline: 2px solid var(--sc-accent); outline-offset: 2px; }
::selection { background: color-mix(in srgb, var(--sc-accent) 22%, transparent); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }
  *:active { transform: none !important; }
}

/* ---- the page ---------------------------------------------------- */

main.sc-shell {
  margin: auto;
  width: min(720px, 100%);
  padding: 40px 28px 44px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
main.sc-shell.sc-shell--wide { width: min(920px, 100%); }

.sc-eyebrow {
  font-family: var(--sc-font-mono);
  font-size: 11px;
  font-variant-ligatures: none;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sc-muted);
}
.sc-title {
  margin: 0;
  font-family: var(--sc-font-display);
  font-size: 26px;
  font-weight: 560;
  line-height: 1.25;
  letter-spacing: -0.015em;
  font-variation-settings: "SOFT" 3;
}
/* A term set in code inside a title becomes a small chip, as on the plate. */
.sc-title code {
  font-family: var(--sc-font-mono);
  font-size: 0.86em;
  font-weight: 400;
  letter-spacing: -0.01em;
  padding: 1px 6px 2px;
  border: 1px solid var(--sc-border);
  border-radius: 5px;
  background: var(--sc-surface-alt);
}
.sc-sub { margin: 0; color: var(--sc-muted); font-size: 16px; line-height: 1.6; max-width: 62ch; }
.sc-sub code, .sc-mono {
  font-family: var(--sc-font-mono);
  font-variant-ligatures: none;
  color: var(--sc-fg);
}
/* Keyboard hints and marginalia — utility text, so mono. */
.sc-hint {
  margin: 0;
  font-family: var(--sc-font-mono);
  font-size: 11.5px;
  font-variant-ligatures: none;
  letter-spacing: 0.04em;
  color: var(--sc-muted);
}
.sc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.sc-stack { display: flex; flex-direction: column; gap: 10px; }

/* ---- buttons ------------------------------------------------------ */

.sc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  font-family: var(--sc-font);
  font-size: 14px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  padding: 11px 16px;
  border-radius: var(--sc-radius-btn);
  border: 1px solid var(--sc-border);
  background: var(--sc-surface-alt);
  color: var(--sc-fg);
  text-align: center;
  transition:
    background-color var(--sc-dur) var(--sc-ease),
    border-color var(--sc-dur) var(--sc-ease),
    color var(--sc-dur) var(--sc-ease),
    box-shadow var(--sc-dur-press) var(--sc-ease),
    transform var(--sc-dur-press) var(--sc-ease);
}
.sc-btn:hover:not(:disabled) { border-color: var(--sc-border-strong); background: var(--sc-surface); }
/* Letterpress: every button takes a 1px impression when pressed (§4.2). */
.sc-btn:active:not(:disabled) { transform: translateY(1px); box-shadow: var(--sc-press); }
.sc-btn:disabled { opacity: 0.5; cursor: default; }
.sc-btn--primary {
  background: var(--sc-accent);
  color: var(--sc-accent-fg);
  border-color: transparent;
  box-shadow: var(--sc-shadow-btn);
}
.sc-btn--primary:hover:not(:disabled) { background: var(--sc-accent-hover); border-color: transparent; }
.sc-btn--primary:active:not(:disabled) { box-shadow: var(--sc-press-deep); }
.sc-btn--ghost { background: transparent; }
.sc-btn--ghost:hover:not(:disabled) { background: var(--sc-surface-alt); }
.sc-btn--sm { font-size: 12.5px; padding: 8px 12px; }

/* ---- panels ------------------------------------------------------- */

.sc-panel {
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius);
  background: var(--sc-surface-alt);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sc-panel__label {
  margin: 0;
  font-family: var(--sc-font-mono);
  font-size: 11px;
  font-variant-ligatures: none;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sc-muted);
}
.sc-panel__body { margin: 0; white-space: pre-wrap; font-size: 15px; }

/* ---- the feedback banner ------------------------------------------ */

/* A 3px rule in the tone's ink over its wash — no box, just a margin note. */
.sc-feedback {
  border-left: 3px solid var(--sc-border-strong);
  border-radius: 0 var(--sc-radius-row) var(--sc-radius-row) 0;
  background: var(--sc-surface-alt);
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sc-feedback__title {
  font-family: var(--sc-font-mono);
  font-size: 11px;
  font-variant-ligatures: none;
  font-weight: 400;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sc-muted);
}
.sc-feedback__body { margin: 0; white-space: pre-wrap; font-size: 14.5px; line-height: 1.55; }
.sc-feedback--right { border-left-color: var(--sc-success); background: var(--sc-wash-moss); }
.sc-feedback--right .sc-feedback__title { color: var(--sc-success-deep); }
.sc-feedback--close { border-left-color: var(--sc-accent); background: var(--sc-wash-ink); }
.sc-feedback--close .sc-feedback__title { color: var(--sc-accent); }
.sc-feedback--wrong { border-left-color: var(--sc-danger); background: var(--sc-wash-danger); }
.sc-feedback--wrong .sc-feedback__title { color: var(--sc-danger); }

/* ---- choices ------------------------------------------------------ */

.sc-choices { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.sc-choice {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  width: 100%;
  text-align: left;
  font: inherit;
  font-size: 15px;
  line-height: 1.45;
  cursor: pointer;
  padding: 13px 15px;
  border-radius: var(--sc-radius-row);
  border: 1px solid var(--sc-border);
  background: var(--sc-surface);
  color: var(--sc-fg);
  transition:
    background-color var(--sc-dur) var(--sc-ease),
    border-color var(--sc-dur) var(--sc-ease),
    box-shadow var(--sc-dur-press) var(--sc-ease),
    transform var(--sc-dur-press) var(--sc-ease);
}
.sc-choice:hover:not(:disabled) { border-color: var(--sc-border-strong); background: var(--sc-surface-alt); }
.sc-choice:active:not(:disabled) { transform: translateY(1px); box-shadow: var(--sc-press); }
.sc-choice:disabled { cursor: default; }
/* The keycap: a mono digit on its own small plate, as on the plate II rows. */
.sc-choice__key {
  flex: none;
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  font-family: var(--sc-font-mono);
  font-variant-ligatures: none;
  font-size: 11px;
  line-height: 1;
  color: var(--sc-muted);
  border: 1px solid var(--sc-border);
  border-radius: 4px;
  background: var(--sc-bg);
  transform: translateY(1px);
}
.sc-choice__text { min-width: 0; }
.sc-choice--selected {
  border-color: color-mix(in srgb, var(--sc-accent) 50%, var(--sc-border));
  background: var(--sc-tint-ink);
}
.sc-choice--selected .sc-choice__key {
  border-color: color-mix(in srgb, var(--sc-accent) 45%, var(--sc-border));
  color: var(--sc-accent);
}
/* Declared after --selected on purpose: a revealed pick is both. */
.sc-choice--correct {
  border-color: color-mix(in srgb, var(--sc-success) 55%, var(--sc-border));
  background: var(--sc-tint-moss);
}
.sc-choice--correct .sc-choice__key {
  border-color: color-mix(in srgb, var(--sc-success) 50%, var(--sc-border));
  color: var(--sc-success-deep);
}
.sc-choice--incorrect {
  border-color: color-mix(in srgb, var(--sc-danger) 55%, var(--sc-border));
  background: var(--sc-tint-danger);
}
.sc-choice--incorrect .sc-choice__key {
  border-color: color-mix(in srgb, var(--sc-danger) 50%, var(--sc-border));
  color: var(--sc-danger);
}

/* ---- the reveal --------------------------------------------------- */

.sc-reveal { display: flex; flex-direction: column; gap: 12px; }
.sc-reveal__content {
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius);
  background: var(--sc-surface);
  padding: 18px 20px;
  font-size: 16px;
  line-height: 1.6;
}

/* ---- self-grade --------------------------------------------------- */

.sc-grade { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.sc-grade__btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 11px 13px 12px;
  background: var(--sc-surface);
  text-align: left;
  white-space: normal;
}
.sc-grade__btn:hover:not(:disabled) { background: var(--sc-surface-alt); transform: translateY(-1px); }
.sc-grade__btn:active:not(:disabled) { transform: translateY(1px); }
/* The label reads "1 · again"; the sentence case belongs to the button. */
.sc-grade__name { font-weight: 500; font-size: 14px; text-transform: capitalize; }
.sc-grade__hint { font-size: 11.5px; font-weight: 400; line-height: 1.35; color: var(--sc-muted); }
.sc-grade__btn--again:hover:not(:disabled) { border-color: color-mix(in srgb, var(--sc-danger) 55%, var(--sc-border)); }
.sc-grade__btn--easy:hover:not(:disabled) { border-color: color-mix(in srgb, var(--sc-success) 55%, var(--sc-border)); }
.sc-grade__btn--good:hover:not(:disabled) { border-color: color-mix(in srgb, var(--sc-accent) 55%, var(--sc-border)); }
/* Doubled class so the chooser's pressed state outranks .sc-btn:hover. */
.sc-btn.sc-grade__btn[aria-pressed="true"] {
  border-color: var(--sc-accent);
  background: var(--sc-tint-ink-hi);
  box-shadow: inset 0 0 0 1px var(--sc-accent);
}

@media (max-width: 560px) {
  .sc-grade { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

/* ---- the editor field --------------------------------------------- */

.sc-editor {
  width: 100%;
  min-height: 190px;
  resize: vertical;
  font-family: var(--sc-font-mono);
  font-variant-ligatures: none;
  font-size: 13.5px;
  line-height: 1.6;
  tab-size: 2;
  padding: 12px 14px;
  border-radius: var(--sc-radius-row);
  border: 1px solid var(--sc-border);
  background: var(--sc-surface-alt);
  color: var(--sc-fg);
  transition: border-color var(--sc-dur) var(--sc-ease);
}
.sc-editor::placeholder { color: var(--sc-muted); opacity: 1; }
.sc-editor:hover:not(:disabled) { border-color: var(--sc-border-strong); }
.sc-editor:focus-visible { outline: 2px solid var(--sc-accent); outline-offset: 2px; border-color: var(--sc-border-strong); }
.sc-editor:disabled { opacity: 0.75; resize: none; }

/* ---- test cases --------------------------------------------------- */

.sc-cases { display: flex; flex-direction: column; gap: 8px; }
.sc-cases__title {
  margin: 0;
  font-family: var(--sc-font-mono);
  font-size: 11px;
  font-variant-ligatures: none;
  font-weight: 400;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sc-muted);
}
.sc-case {
  display: flex;
  gap: 10px;
  align-items: baseline;
  font-family: var(--sc-font-mono);
  font-variant-ligatures: none;
  font-size: 12.5px;
}
.sc-case__mark { flex: none; width: 1.1em; font-weight: 500; }
.sc-case--pass .sc-case__mark { color: var(--sc-success-deep); }
.sc-case--fail .sc-case__mark { color: var(--sc-danger); }
.sc-case__detail { color: var(--sc-muted); word-break: break-word; }

/* ---- streamed AI output ------------------------------------------- */

.sc-stream__body { margin: 0; white-space: pre-wrap; min-height: 1.5em; }
.sc-stream__body.sc-stream--live::after {
  /* U+258D LEFT FIVE EIGHTHS BLOCK, as a CSS escape so the chunk stays ASCII. */
  content: "\\258D";
  color: var(--sc-accent);
  animation: sc-blink 1s steps(2, start) infinite;
}
@keyframes sc-blink { to { visibility: hidden; } }

/* ---- when there is no card to show -------------------------------- */

.sc-fatal {
  margin: auto;
  width: min(560px, 100%);
  padding: 32px 28px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.sc-fatal__title {
  margin: 0;
  font-family: var(--sc-font-display);
  font-size: 22px;
  font-weight: 560;
  letter-spacing: -0.015em;
  font-variation-settings: "SOFT" 3;
}
.sc-fatal__body {
  margin: 0;
  padding: 12px 16px;
  border-left: 3px solid var(--sc-danger);
  border-radius: 0 var(--sc-radius-row) var(--sc-radius-row) 0;
  background: var(--sc-wash-danger);
  font-family: var(--sc-font-mono);
  font-variant-ligatures: none;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--sc-muted);
  white-space: pre-wrap;
  word-break: break-word;
}
`;
