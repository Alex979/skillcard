/**
 * `bun test src/server/cardBuild.test.ts`
 *
 * Proves the three things the react-card pipeline stands on: the module
 * registry really does satisfy named *and* default imports at run time, the
 * import allowlist is enforced with a message the repair loop can use, and the
 * compiled output is self-contained (no bare imports survive into a frame that
 * has no network).
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { PATHS } from "./paths";
import {
  CARD_IMPORT_ALLOWLIST,
  CardCompileError,
  buildVendorChunk,
  compileCard,
} from "./cardBuild";
import { cardRuntimeRoutes } from "./cardRuntimeRoutes";
import { buildReactSrcDoc } from "../web/CardFrame";

/** Mirrors `moduleValue()` in src/kit/runtime/registry.ts. */
function flatten(namespace: object): unknown {
  const value = (namespace as Record<string, unknown>)["default"];
  return value && (typeof value === "object" || typeof value === "function")
    ? value
    : namespace;
}

/** Stand in for the core vendor chunk so a compiled card can actually be run. */
async function installRegistry(): Promise<void> {
  const [react, jsxRuntime, jsxDevRuntime, kit] = await Promise.all([
    import("react"),
    import("react/jsx-runtime"),
    import("react/jsx-dev-runtime"),
    import("../kit/index"),
  ]);
  (globalThis as Record<string, unknown>)["__SC_MODULES"] = {
    react: flatten(react),
    "react/jsx-runtime": flatten(jsxRuntime),
    "react/jsx-dev-runtime": flatten(jsxDevRuntime),
    "@skillcard/kit": flatten(kit),
  };
}

function evaluateCard(js: string): Record<string, unknown> {
  delete (globalThis as Record<string, unknown>)["__SC_CARD"];
  new Function(js)();
  const card = (globalThis as Record<string, unknown>)["__SC_CARD"];
  if (!card) throw new Error("the compiled card never set window.__SC_CARD");
  return card as Record<string, unknown>;
}

const INTEROP_CARD = `
import React, { useState, Fragment } from "react";
import * as ReactNs from "react";
import { Button, CardShell, useCard, mulberry32 } from "@skillcard/kit";
import kit from "@skillcard/kit";

export const probe = {
  reactDefaultCreateElement: typeof React.createElement,
  reactNamedUseState: typeof useState,
  reactNamedFragment: typeof Fragment,
  reactNamespaceUseMemo: typeof ReactNs.useMemo,
  kitNamedButton: typeof Button,
  kitNamedCardShell: typeof CardShell,
  kitNamedUseCard: typeof useCard,
  kitDefaultButton: typeof kit.Button,
  kitDefaultMulberry: typeof kit.mulberry32,
  seededDraw: mulberry32(42)(),
};

export default function Card() {
  const [n] = useState(0);
  return <div className="probe">{n}</div>;
}
`;

const THREE_CARD = `
import * as THREE from "three";
import { useCard } from "@skillcard/kit";

export const probe = { scene: typeof THREE.Scene };

export default function Card() {
  useCard();
  return <div />;
}
`;

const BAD_IMPORT_CARD = `
import lodash from "lodash";
export default function Card() {
  return <div>{lodash.chunk([1, 2, 3], 2).length}</div>;
}
`;

describe("compileCard", () => {
  test("named and default imports both resolve through the registry", async () => {
    const compiled = await compileCard(INTEROP_CARD);
    expect(compiled.libs).toEqual([]);

    await installRegistry();
    const card = evaluateCard(compiled.js);

    expect(typeof card["default"]).toBe("function");
    expect(card["probe"]).toEqual({
      reactDefaultCreateElement: "function",
      reactNamedUseState: "function",
      reactNamedFragment: "symbol",
      reactNamespaceUseMemo: "function",
      kitNamedButton: "function",
      kitNamedCardShell: "function",
      kitNamedUseCard: "function",
      kitDefaultButton: "function",
      kitDefaultMulberry: "function",
      // mulberry32 is deterministic; if this drifts, every randomized card's
      // replay drifts with it.
      seededDraw: 0.6011037519201636,
    });
  });

  test("the compiled bundle is self-contained — no bare imports survive", async () => {
    const { js } = await compileCard(INTEROP_CARD);
    expect(js).not.toMatch(/^\s*import\s/m);
    expect(js).not.toMatch(/\bimport\s*\(/);
    expect(js).not.toMatch(/\bfrom\s*["'](?:react|three|@skillcard\/kit)/);
    expect(js).not.toMatch(/^\s*export\s/m);
    expect(js.trimStart().startsWith("(()")).toBe(true);
    // Every dependency is read back out of the host-injected registry instead.
    expect(js).toContain("__SC_MODULES");
    expect(js).toContain("__SC_CARD");
  });

  test("the shim fails loudly when the runtime chunk is missing", async () => {
    const { js } = await compileCard(INTEROP_CARD);
    delete (globalThis as Record<string, unknown>)["__SC_MODULES"];
    expect(() => evaluateCard(js)).toThrow(/did not provide "react"/);
  });

  test("importing three is compiled and reported in libs", async () => {
    const compiled = await compileCard(THREE_CARD);
    expect(compiled.libs).toEqual(["three"]);
    // Minification rewrites `__SC_MODULES["three"]` to a dot access.
    expect(compiled.js).toMatch(/__SC_MODULES(?:\.three|\["three"\])/);
    // The library itself is never bundled into the card — it arrives as its own
    // vendor chunk, injected only when libs says so.
    expect(compiled.js.length).toBeLessThan(50_000);
  });

  test("a disallowed import throws CardCompileError listing the allowlist", async () => {
    let thrown: unknown;
    try {
      await compileCard(BAD_IMPORT_CARD);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CardCompileError);
    const error = thrown as CardCompileError;
    expect(error.kind).toBe("disallowed-import");
    expect(error.specifiers).toEqual(["lodash"]);
    expect(error.message).toContain('"lodash"');
    for (const allowed of CARD_IMPORT_ALLOWLIST) {
      expect(error.message).toContain(allowed);
    }
  });

  test.each([
    ["a relative sibling", "./secret"],
    ["a relative escape", "../../README.md"],
    ["a deep relative escape", "./../../package.json"],
    ["a POSIX absolute path", "/etc/passwd"],
    ["a Windows absolute path", "C:\\Windows\\win.ini"],
    ["a Windows absolute path with forward slashes", "C:/Windows/win.ini"],
    ["a UNC-ish path", "\\\\server\\share\\secret.txt"],
  ])(
    "a path import (%s) is rejected, and nothing from disk is bundled",
    async (_label, specifier) => {
      const source =
        `import secret from ${JSON.stringify(specifier)};\n` +
        `export default function Card() {\n` +
        `  return <pre>{String(secret)}</pre>;\n` +
        `}\n`;

      let thrown: unknown;
      let js: string | undefined;
      try {
        js = (await compileCard(source)).js;
      } catch (err) {
        thrown = err;
      }

      expect(js).toBeUndefined();
      expect(thrown).toBeInstanceOf(CardCompileError);
      const error = thrown as CardCompileError;
      expect(error.kind).toBe("disallowed-import");
      expect(error.specifiers).toEqual([specifier]);
      expect(error.message).toContain(JSON.stringify(specifier));
    },
  );

  test("a card cannot read a real file off the filesystem by path", async () => {
    // package.json certainly exists and has recognisable contents. The bundle
    // is served verbatim by GET /api/cards/:id, so a card that can import it
    // can exfiltrate it — the compile has to fail before the file is read.
    const absolute = resolve(PATHS.root, "package.json");
    const specifiers = [
      "../package.json",
      "../../package.json",
      absolute,
      absolute.split("\\").join("/"),
    ];

    for (const specifier of specifiers) {
      const source =
        `import pkg from ${JSON.stringify(specifier)};\n` +
        `export const leaked = JSON.stringify(pkg);\n` +
        `export default function Card() {\n` +
        `  return <pre>{leaked}</pre>;\n` +
        `}\n`;

      let thrown: unknown;
      let js = "";
      try {
        js = (await compileCard(source)).js;
      } catch (err) {
        thrown = err;
      }
      expect(js).toBe("");
      expect(thrown).toBeInstanceOf(CardCompileError);
      // `disallowed-import`, not `build-failed`: the resolution was refused on
      // sight rather than attempted and happening to fail.
      expect((thrown as CardCompileError).kind).toBe("disallowed-import");
      expect((thrown as CardCompileError).specifiers).toEqual([specifier]);
    }
  });

  test("a card with no imports at all still compiles", async () => {
    const compiled = await compileCard(
      "export default function Card() {\n  return <div>hi</div>;\n}\n",
    );
    expect(compiled.libs).toEqual([]);
    expect(compiled.js).toContain("__SC_CARD");
  });

  test("a syntax error throws CardCompileError, not an AggregateError", async () => {
    let thrown: unknown;
    try {
      await compileCard("export default function Card( {\n  return <div>;\n}\n");
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CardCompileError);
    expect((thrown as CardCompileError).kind).toBe("build-failed");
  });
});

describe("buildVendorChunk", () => {
  test("core defines the registry and the boot entry point, and parses", async () => {
    const core = await buildVendorChunk("core");
    expect(() => new Function(core)).not.toThrow();
    expect(core).toContain("__SC_MODULES");
    expect(core).toContain("__SC_BOOT");
    for (const spec of ["react", "react-dom/client", "react/jsx-runtime", "@skillcard/kit"]) {
      expect(core).toContain(spec);
    }
    // React's production build, not the development one.
    expect(core).not.toContain("react-dom.development.js");
    console.log(`[chunk] core ${core.length} bytes`);
  });

  test("core is cached — the second call returns the identical text", async () => {
    const a = await buildVendorChunk("core");
    const b = await buildVendorChunk("core");
    expect(b).toBe(a);
  });

  test("three registers itself on the existing registry, and parses", async () => {
    const three = await buildVendorChunk("three");
    expect(() => new Function(three)).not.toThrow();
    expect(three).toContain("__SC_MODULES");
    expect(three.length).toBeGreaterThan(100_000);
    console.log(`[chunk] three ${three.length} bytes`);
  });
});

describe("GET /api/card-runtime", () => {
  test("carries an ETag and answers a matching If-None-Match with 304", async () => {
    const res = await cardRuntimeRoutes.request("/?chunk=core");
    expect(res.status).toBe(200);
    const etag = res.headers.get("etag");
    expect(etag).toMatch(/^"[\w-]+"$/);
    expect((await res.text()).length).toBeGreaterThan(1000);

    // The client's whole invalidation story: revalidate, get a 304, keep the
    // copy it already has. Without a validator it re-downloads 170KB per card
    // mount, or worse, injects a stale runtime after a `bun --watch` restart.
    const fresh = await cardRuntimeRoutes.request("/?chunk=core", {
      headers: { "if-none-match": etag! },
    });
    expect(fresh.status).toBe(304);
    expect(fresh.headers.get("etag")).toBe(etag);
    expect(await fresh.text()).toBe("");

    // A weak tag, and a list of candidates, both still match.
    const weak = await cardRuntimeRoutes.request("/?chunk=core", {
      headers: { "if-none-match": `"other", W/${etag!}` },
    });
    expect(weak.status).toBe(304);

    // A tag from an older build does not.
    const stale = await cardRuntimeRoutes.request("/?chunk=core", {
      headers: { "if-none-match": '"nope"' },
    });
    expect(stale.status).toBe(200);
    expect((await stale.text()).length).toBeGreaterThan(1000);

    // Each chunk is validated independently.
    const three = await cardRuntimeRoutes.request("/?chunk=three");
    expect(three.headers.get("etag")).not.toBe(etag);
  });

  test("an unknown chunk is a 400, not a 304", async () => {
    const res = await cardRuntimeRoutes.request("/?chunk=jquery", {
      headers: { "if-none-match": "*" },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("unknown_chunk");
  });
});

describe("buildReactSrcDoc", () => {
  test("assembles the shell in registry → card → boot order", () => {
    const doc = buildReactSrcDoc({
      title: "Demo",
      core: "/*core*/",
      js: "/*card*/",
    });
    expect(doc.indexOf("/*core*/")).toBeLessThan(doc.indexOf("/*card*/"));
    expect(doc.indexOf("/*card*/")).toBeLessThan(doc.indexOf("__SC_BOOT"));
    expect(doc).toContain('<div id="sc-root"></div>');
    expect(doc).not.toContain("chunk=three");
  });

  test("library chunks land between core and the card, in order", () => {
    const doc = buildReactSrcDoc({
      title: "Demo",
      core: "/*core*/",
      libs: ["/*three*/", "/*second*/"],
      js: "/*card*/",
    });
    expect(doc.indexOf("/*core*/")).toBeLessThan(doc.indexOf("/*three*/"));
    expect(doc.indexOf("/*three*/")).toBeLessThan(doc.indexOf("/*second*/"));
    expect(doc.indexOf("/*second*/")).toBeLessThan(doc.indexOf("/*card*/"));
    expect(doc.indexOf("/*card*/")).toBeLessThan(doc.indexOf("__SC_BOOT"));
  });

  test("a </script> inside bundled code cannot break out of the tag", () => {
    const doc = buildReactSrcDoc({
      title: 'Ampersand & "quote" <tag>',
      core: 'var a = "</script><img onerror=alert(1)>";',
      js: "var b = 1;",
    });
    expect(doc).not.toContain("</script><img");
    expect(doc).toContain("<\\/script>");
    expect(doc).toContain("Ampersand &amp; &quot;quote&quot; &lt;tag&gt;");
  });
});
