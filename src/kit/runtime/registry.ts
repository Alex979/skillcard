/**
 * `window.__SC_MODULES` — the module registry a compiled card resolves its
 * imports against.
 *
 * A card never loads anything: the host injects the vendor chunk(s) first, they
 * populate this map, and the card's bundle contains a CommonJS shim per
 * specifier that just reads it back out. That is what lets both
 * `import React from "react"` and `import { useState } from "react"` work
 * against the same registry entry — the bundler's `__toESM` interop puts the
 * whole entry on `.default` and forwards named imports to its properties, so a
 * registry value must be the *flat* module object (named exports as own
 * properties), not an ES namespace wrapper.
 */

declare global {
  interface Window {
    __SC_MODULES?: Record<string, unknown>;
    __SC_BOOT?: (cardModule: unknown) => void;
    __SC_CARD?: unknown;
  }
}

/** Get (creating if needed) the shared registry object. */
export function registry(): Record<string, unknown> {
  const w = window as Window;
  if (!w.__SC_MODULES) w.__SC_MODULES = {};
  return w.__SC_MODULES;
}

/**
 * Flatten a bundled namespace import to the value the registry should hold.
 *
 * For a CommonJS dependency (react, react-dom, the jsx runtimes) the bundler
 * hangs the real `module.exports` off `.default`, and that object already
 * carries every named export — so prefer it. For a true ES module (the kit,
 * three) there is no meaningful `.default`, and the namespace itself is the
 * module object.
 */
export function moduleValue(namespace: object): unknown {
  const asRecord = namespace as Record<string, unknown>;
  const fallback = asRecord["default"];
  if (fallback && (typeof fallback === "object" || typeof fallback === "function")) {
    return fallback;
  }
  return namespace;
}
