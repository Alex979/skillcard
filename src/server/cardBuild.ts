/**
 * Compiling react cards, and building the vendor chunks they run against.
 *
 * The card frame is `sandbox="allow-scripts"` without `allow-same-origin`, so
 * its origin is opaque: it has no same-origin access to the host, and every
 * relative URL resolves against nothing it can use. That is **not** a network
 * block — the sandbox would happily let a card fetch a script off the web — so
 * self-containment is a rule the static checks enforce (`checkSelfContained` in
 * `generate.ts`), not a property of the frame. Everything a card needs
 * therefore ships as inline script text, in this order:
 *
 * ```
 *   <script> core chunk  </script>   // window.__SC_MODULES + window.__SC_BOOT
 *   <script> three chunk </script>   // optional, adds "three" to the registry
 *   <script> card.js     </script>   // window.__SC_CARD = the card's exports
 *   <script> window.__SC_BOOT(window.__SC_CARD) </script>
 * ```
 *
 * The card is bundled with a plugin that rewrites every allowlisted bare
 * specifier into a one-line CommonJS shim reading `window.__SC_MODULES[spec]`.
 * CommonJS is the point: the bundler's `__toESM` interop then makes both
 * `import React from "react"` and `import { useState } from "react"` resolve
 * against the same registry entry at run time, without the compiler needing to
 * know React's export list. Anything outside the allowlist is a
 * {@link CardCompileError}, whose message is fed verbatim to the model's repair
 * loop (SPEC §6).
 */
import { resolve } from "node:path";
import { PATHS } from "./paths";

/** Everything a `card.tsx` is allowed to import, in the order the model sees them. */
export const CARD_IMPORT_ALLOWLIST = [
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "@skillcard/kit",
  "three",
] as const;

/**
 * Resolvable, but not advertised: Bun's bundler emits calls to the *dev*
 * automatic JSX runtime whatever `jsx.development` says (Bun 1.3.14), so the
 * specifier has to resolve even though no card writes it by hand.
 */
const INTERNAL_SPECIFIERS = ["react/jsx-dev-runtime"];

/**
 * Allowlisted specifiers that are NOT in the core chunk and need one of their
 * own. Mirrored into `meta.libs`, which is what tells the host to inject it.
 */
export const CARD_LIB_SPECIFIERS = ["three"] as const;

export const VENDOR_CHUNKS = ["core", "three"] as const;
export type VendorChunk = (typeof VENDOR_CHUNKS)[number];

export function isVendorChunk(value: string): value is VendorChunk {
  return (VENDOR_CHUNKS as readonly string[]).includes(value);
}

export interface CompiledCard {
  /** Self-contained IIFE that sets `window.__SC_CARD`. No bare imports remain. */
  js: string;
  /** Allowlisted libraries the card actually imported, e.g. `["three"]`. */
  libs: string[];
  /** Non-fatal bundler diagnostics. */
  warnings: string[];
}

export type CardCompileErrorKind = "disallowed-import" | "build-failed";

/**
 * A card that will not compile. `message` is written for the model, not for a
 * log: the repair loop passes it through as the complaint, so it names the
 * offending specifier and lists every legal one.
 */
export class CardCompileError extends Error {
  readonly kind: CardCompileErrorKind;
  /** The offending import specifiers, for `kind: "disallowed-import"`. */
  readonly specifiers: string[];
  /** The full allowlist, so callers can render their own message if they want. */
  readonly allowed: readonly string[] = CARD_IMPORT_ALLOWLIST;

  constructor(
    message: string,
    options: { kind: CardCompileErrorKind; specifiers?: string[] },
  ) {
    super(message);
    this.name = "CardCompileError";
    this.kind = options.kind;
    this.specifiers = options.specifiers ?? [];
  }
}

/** Virtual paths: the card never touches disk, so nothing can be imported by path either. */
const VIRTUAL_DIR = "/skillcard";
const CARD_PATH = `${VIRTUAL_DIR}/card.tsx`;
const ENTRY_PATH = `${VIRTUAL_DIR}/entry.ts`;
/** The one path-shaped import the build itself makes: entry → card. */
const CARD_SPECIFIER = "./card.tsx";
const SHIM_NAMESPACE = "sc-module";

/**
 * Every specifier except the build's own two edges — the virtual entry point,
 * and that entry's `./card.tsx` import.
 *
 * Those two have to reach Bun's resolver, which serves them from the virtual
 * `files` map; returning `null`/`undefined` from `onResolve` is not the same as
 * never matching (it fails the resolution outright), and resolving them
 * explicitly from the plugin changes how the card is transpiled — unused
 * imports get elided before the plugin ever sees them, which would quietly stop
 * reporting a card's disallowed imports to the repair loop. So the exemption is
 * expressed as a filter, and every other specifier — bare *or* path-shaped —
 * is handled below.
 *
 * A card that writes one of these two literals itself is harmless: both resolve
 * to virtual files, so the worst it can do is import itself.
 */
const RESOLVE_FILTER = new RegExp(
  `^(?!${[ENTRY_PATH, CARD_SPECIFIER]
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("$|")}$)`,
);

function allowlistMessage(specifier: string): string {
  return (
    `card.tsx imports ${JSON.stringify(specifier)}, which is not available ` +
    `inside a card. A card runs in a sandboxed iframe and must be self-contained, ` +
    `so it may only import from: ${CARD_IMPORT_ALLOWLIST.join(", ")}. ` +
    `Everything else has to be written inline in the card itself.`
  );
}

/**
 * Rewrites bare specifiers to registry shims and records what was seen.
 * `disallowed` collects anything off the allowlist so the caller can throw a
 * typed error after the build instead of relying on plugin error propagation.
 */
function registryPlugin(
  seen: Set<string>,
  disallowed: Set<string>,
): Bun.BunPlugin {
  const resolvable = new Set<string>([
    ...CARD_IMPORT_ALLOWLIST,
    ...INTERNAL_SPECIFIERS,
  ]);
  return {
    name: "skillcard-module-registry",
    setup(build) {
      // Path-shaped specifiers are handled here too, not waved through to
      // Bun's filesystem resolver. A card that imports `./secret`,
      // `../../README.md`, `/etc/passwd` or `C:\…` would otherwise have the
      // file inlined into a bundle that `GET /api/cards/:id` hands straight
      // back — an arbitrary file read from anything that can submit a card.
      build.onResolve({ filter: RESOLVE_FILTER }, (args) => {
        if (args.namespace === SHIM_NAMESPACE) return null;
        if (resolvable.has(args.path)) seen.add(args.path);
        else disallowed.add(args.path);
        // Route it to a shim either way: the build stays quiet and the caller
        // reports one clean error listing every offending specifier at once.
        return { path: args.path, namespace: SHIM_NAMESPACE };
      });

      build.onLoad({ filter: /.*/, namespace: SHIM_NAMESPACE }, (args) => {
        const spec = JSON.stringify(args.path);
        const complaint = JSON.stringify(
          `The skillcard runtime did not provide ${spec} — the host must ` +
            `inject the vendor chunk before the card.`,
        );
        return {
          contents:
            `var m = globalThis.__SC_MODULES && globalThis.__SC_MODULES[${spec}];\n` +
            `if (!m) throw new Error(${complaint});\n` +
            `module.exports = m;\n`,
          loader: "js",
        };
      });
    },
  };
}

/**
 * Bundle one `card.tsx` into the script the host injects.
 *
 * @throws {CardCompileError} on a disallowed import or any bundler failure.
 */
export async function compileCard(source: string): Promise<CompiledCard> {
  const seen = new Set<string>();
  const disallowed = new Set<string>();

  const result = await Bun.build({
    entrypoints: [ENTRY_PATH],
    files: {
      [ENTRY_PATH]:
        `import * as card from "./card.tsx";\n` +
        `globalThis.__SC_CARD = card;\n`,
      [CARD_PATH]: source,
    },
    target: "browser",
    format: "iife",
    jsx: { runtime: "automatic", importSource: "react", development: false },
    plugins: [registryPlugin(seen, disallowed)],
    // A non-literal `import()` would survive to run time and fail silently in
    // the sandbox; make it a build error the model can be told about instead.
    allowUnresolved: [],
    define: { "process.env.NODE_ENV": '"production"' },
    minify: { whitespace: false, syntax: true, identifiers: false },
    sourcemap: "none",
    throw: false,
  });

  if (disallowed.size > 0) {
    const specifiers = [...disallowed].sort();
    throw new CardCompileError(
      specifiers.map(allowlistMessage).join("\n"),
      { kind: "disallowed-import", specifiers },
    );
  }

  if (!result.success || result.outputs.length === 0) {
    const problems = result.logs
      .filter((log) => log.level === "error")
      .map((log) => log.message);
    throw new CardCompileError(
      `card.tsx did not compile:\n${problems.join("\n") || "unknown build failure"}`,
      { kind: "build-failed" },
    );
  }

  const js = await result.outputs[0]!.text();
  const libs = CARD_LIB_SPECIFIERS.filter((lib) => seen.has(lib));
  const warnings = result.logs
    .filter((log) => log.level === "warning")
    .map((log) => log.message);

  return { js, libs: [...libs], warnings };
}

const ENTRYPOINTS: Record<VendorChunk, string> = {
  core: "src/kit/runtime/core.entry.ts",
  three: "src/kit/runtime/three.entry.ts",
};

const chunks = new Map<VendorChunk, Promise<string>>();

async function buildChunk(chunk: VendorChunk): Promise<string> {
  const result = await Bun.build({
    entrypoints: [resolve(PATHS.root, ENTRYPOINTS[chunk])],
    target: "browser",
    format: "iife",
    jsx: { runtime: "automatic", importSource: "react", development: false },
    // React and three both branch on this; without it the chunk carries the
    // whole development build and its warnings.
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    sourcemap: "none",
    throw: false,
  });

  if (!result.success || result.outputs.length === 0) {
    const problems = result.logs
      .filter((log) => log.level === "error")
      .map((log) => log.message)
      .join("\n");
    throw new Error(`Could not build the "${chunk}" card runtime chunk:\n${problems}`);
  }
  return result.outputs[0]!.text();
}

/**
 * The `core` / `three` vendor chunk as inline-ready script text.
 *
 * Built once per server boot and cached in memory — the contents only change
 * when the kit's source does, and the dev server restarts on that anyway. A
 * failed build is not cached, so a fix takes effect on the next request.
 */
export function buildVendorChunk(chunk: VendorChunk): Promise<string> {
  let pending = chunks.get(chunk);
  if (!pending) {
    pending = buildChunk(chunk).catch((err: unknown) => {
      chunks.delete(chunk);
      throw err;
    });
    chunks.set(chunk, pending);
  }
  return pending;
}
