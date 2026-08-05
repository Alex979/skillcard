/**
 * The one stylesheet every react card gets, injected by `__SC_BOOT` before the
 * card mounts.
 *
 * Two rules govern everything here:
 *  1. **Only `var(--sc-*)` for colour, radius and type.** The `:root` block is a
 *     fallback mirroring `src/web/theme.ts`; the real values arrive in
 *     `host:init` and are written onto `:root` as inline properties, which win.
 *  2. **No Tailwind.** The card frame is an opaque origin with no network, so
 *     there is no stylesheet to load — this string is it.
 */
export const BASE_CSS = `
:root {
  --sc-bg: #12131a;
  --sc-surface: #1b1d27;
  --sc-surface-alt: #232634;
  --sc-border: #31344a;
  --sc-fg: #eceef7;
  --sc-muted: #9aa0b8;
  --sc-accent: #7c8cff;
  --sc-accent-fg: #0d0f16;
  --sc-success: #4ec9a0;
  --sc-danger: #ff7b81;
  --sc-radius: 12px;
  --sc-font: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --sc-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  background: var(--sc-bg);
  color: var(--sc-fg);
  font-family: var(--sc-font);
  font-size: 16px;
  line-height: 1.55;
  display: flex;
}
#sc-root { display: flex; flex: 1; min-width: 0; }
[hidden] { display: none !important; }

main.sc-shell {
  margin: auto;
  width: min(680px, 100%);
  padding: 28px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
main.sc-shell.sc-shell--wide { width: min(880px, 100%); }

.sc-eyebrow {
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sc-muted);
}
.sc-title {
  margin: 0;
  font-size: 21px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.sc-sub { margin: 0; color: var(--sc-muted); font-size: 14.5px; }
.sc-sub code, .sc-mono { font-family: var(--sc-font-mono); color: var(--sc-fg); }
.sc-hint { margin: 0; font-size: 12.5px; color: var(--sc-muted); }
.sc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.sc-stack { display: flex; flex-direction: column; gap: 10px; }

.sc-btn {
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  padding: 9px 18px;
  border-radius: var(--sc-radius);
  border: 1px solid var(--sc-border);
  background: var(--sc-surface);
  color: var(--sc-fg);
  text-align: center;
}
.sc-btn:hover:not(:disabled) { border-color: var(--sc-accent); }
.sc-btn:focus-visible { outline: 2px solid var(--sc-accent); outline-offset: 2px; }
.sc-btn:disabled { opacity: 0.5; cursor: default; }
.sc-btn--primary {
  background: var(--sc-accent);
  color: var(--sc-accent-fg);
  border-color: transparent;
}
.sc-btn--ghost { background: transparent; }
.sc-btn--sm { padding: 6px 12px; font-size: 13.5px; }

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
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sc-muted);
}
.sc-panel__body { margin: 0; white-space: pre-wrap; }

.sc-feedback {
  border: 1px solid var(--sc-border);
  border-left-width: 3px;
  border-left-color: var(--sc-border);
  border-radius: var(--sc-radius);
  background: var(--sc-surface-alt);
  padding: 12px 15px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 14.5px;
}
.sc-feedback--right { border-left-color: var(--sc-success); }
.sc-feedback--close { border-left-color: var(--sc-accent); }
.sc-feedback--wrong { border-left-color: var(--sc-danger); }
.sc-feedback__title { font-weight: 600; }
.sc-feedback--right .sc-feedback__title { color: var(--sc-success); }
.sc-feedback--wrong .sc-feedback__title { color: var(--sc-danger); }
.sc-feedback__body { margin: 0; white-space: pre-wrap; }

.sc-choices { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.sc-choice {
  display: flex;
  gap: 11px;
  align-items: baseline;
  width: 100%;
  text-align: left;
  font: inherit;
  cursor: pointer;
  padding: 11px 14px;
  border-radius: var(--sc-radius);
  border: 1px solid var(--sc-border);
  background: var(--sc-surface);
  color: var(--sc-fg);
}
.sc-choice:hover:not(:disabled) { border-color: var(--sc-accent); }
.sc-choice:focus-visible { outline: 2px solid var(--sc-accent); outline-offset: 2px; }
.sc-choice:disabled { cursor: default; }
.sc-choice__key {
  flex: none;
  width: 1.4em;
  font-family: var(--sc-font-mono);
  font-size: 12.5px;
  color: var(--sc-muted);
}
.sc-choice__text { min-width: 0; }
.sc-choice--selected { border-color: var(--sc-accent); }
.sc-choice--correct { border-color: var(--sc-success); }
.sc-choice--correct .sc-choice__key { color: var(--sc-success); }
.sc-choice--incorrect { border-color: var(--sc-danger); }
.sc-choice--incorrect .sc-choice__key { color: var(--sc-danger); }

.sc-reveal { display: flex; flex-direction: column; gap: 12px; }
.sc-reveal__content {
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius);
  background: var(--sc-surface);
  padding: 16px 18px;
  font-size: 16px;
}

.sc-grade { display: flex; flex-wrap: wrap; gap: 8px; }
.sc-grade__btn { flex: 1 1 110px; display: flex; flex-direction: column; gap: 2px; }
.sc-grade__name { font-weight: 600; }
.sc-grade__hint { font-size: 11.5px; font-weight: 400; color: var(--sc-muted); }
.sc-grade__btn--again:hover:not(:disabled) { border-color: var(--sc-danger); }
.sc-grade__btn--easy:hover:not(:disabled) { border-color: var(--sc-success); }
.sc-grade__btn[aria-pressed="true"] {
  border-color: var(--sc-accent);
  box-shadow: inset 0 0 0 1px var(--sc-accent);
}

.sc-editor {
  width: 100%;
  min-height: 190px;
  resize: vertical;
  font-family: var(--sc-font-mono);
  font-size: 13.5px;
  line-height: 1.6;
  tab-size: 2;
  padding: 12px 14px;
  border-radius: var(--sc-radius);
  border: 1px solid var(--sc-border);
  background: var(--sc-surface);
  color: var(--sc-fg);
}
.sc-editor:focus-visible { outline: 2px solid var(--sc-accent); outline-offset: 1px; }
.sc-editor:disabled { opacity: 0.75; resize: none; }

.sc-cases { display: flex; flex-direction: column; gap: 8px; }
.sc-cases__title { margin: 0; font-size: 14px; letter-spacing: 0.02em; }
.sc-case {
  display: flex;
  gap: 10px;
  align-items: baseline;
  font-family: var(--sc-font-mono);
  font-size: 12.5px;
}
.sc-case__mark { flex: none; width: 1.1em; font-weight: 700; }
.sc-case--pass .sc-case__mark { color: var(--sc-success); }
.sc-case--fail .sc-case__mark { color: var(--sc-danger); }
.sc-case__detail { color: var(--sc-muted); word-break: break-word; }

.sc-stream__body { margin: 0; white-space: pre-wrap; min-height: 1.5em; }
.sc-stream__body.sc-stream--live::after {
  /* U+258D LEFT FIVE EIGHTHS BLOCK, as a CSS escape so the chunk stays ASCII. */
  content: "\\258D";
  color: var(--sc-accent);
  animation: sc-blink 1s steps(2, start) infinite;
}
@keyframes sc-blink { to { visibility: hidden; } }

.sc-fatal {
  margin: auto;
  width: min(560px, 100%);
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sc-fatal__title { margin: 0; font-size: 17px; font-weight: 600; color: var(--sc-danger); }
.sc-fatal__body {
  margin: 0;
  font-family: var(--sc-font-mono);
  font-size: 12.5px;
  color: var(--sc-muted);
  white-space: pre-wrap;
  word-break: break-word;
}
`;
