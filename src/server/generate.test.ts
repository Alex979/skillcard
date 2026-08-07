/**
 * `bun test src/server/generate.test.ts`
 *
 * The two halves of stage 2 that never touch the network: pulling a `card.tsx`
 * out of whatever the model actually said, and deciding whether that module is
 * a card. Both run on every generation, and both are what the one-shot repair
 * loop is fed from — a wrong answer here either ships a broken card or burns a
 * repair attempt on a complaint the model cannot act on.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildAndCheckCard,
  checkCard,
  checkReactSource,
  extractCardSource,
  metaFromBrief,
  viewComponentTool,
} from "./generate";
import { wireUsage } from "./llm";
import { PATHS } from "./paths";
import { renderComponentCatalogue, viewKitSource } from "./prompts";
import { usageDetails, type TraceSpan } from "./telemetry";
import { KIT_MANIFEST } from "../kit/manifest";
import * as kit from "../kit/index";
import type { CardBrief, CardGenerator, CardMeta } from "../shared/types";

const CARD = `import { useState } from "react";
import { CardShell, Button, useCard } from "@skillcard/kit";

export default function Card() {
  const { complete } = useCard();
  const [seen, setSeen] = useState(false);
  return (
    <CardShell title="Question">
      <Button onClick={() => (seen ? complete({ grade: "good" }) : setSeen(true))}>
        {seen ? "Continue" : "Show"}
      </Button>
    </CardShell>
  );
}`;

/** The same card with every trace of `complete` removed. */
const NEVER_COMPLETES = CARD.replace(
  "const { complete } = useCard();",
  "useCard();",
).replace('complete({ grade: "good" })', "setSeen(true)");

describe("extractCardSource", () => {
  test("a bare module is returned untouched", () => {
    expect(extractCardSource(CARD)).toBe(CARD);
  });

  test("a module that opens with a comment survives", () => {
    const commented = `/** A flip card. */\n${CARD}`;
    expect(extractCardSource(commented)).toBe(commented);
  });

  test("a ```tsx fence is unwrapped", () => {
    expect(extractCardSource("```tsx\n" + CARD + "\n```")).toBe(CARD);
  });

  test("a bare fence and a ```typescript fence are unwrapped too", () => {
    expect(extractCardSource("```\n" + CARD + "\n```")).toBe(CARD);
    expect(extractCardSource("```typescript\n" + CARD + "\n```\n")).toBe(CARD);
  });

  test("commentary around a fenced module is dropped", () => {
    const reply =
      "Here is the card:\n\n```tsx\n" +
      CARD +
      "\n```\n\nIt uses the kit's CardShell.";
    expect(extractCardSource(reply)).toBe(CARD);
  });

  test("the real module wins over a snippet quoted in the commentary", () => {
    const reply =
      "First, a sketch:\n\n```tsx\nexport default function X() { return null; }\n```\n" +
      "And the card:\n\n```tsx\n" +
      CARD +
      "\n```";
    expect(extractCardSource(reply)).toBe(CARD);
  });

  test("a prose preamble with no fence is cut back to the module", () => {
    expect(extractCardSource(`Sure! Here it is.\n\n${CARD}`)).toBe(CARD);
  });

  test("an unterminated fence still yields the module", () => {
    expect(extractCardSource("```tsx\n" + CARD)).toBe(CARD);
  });

  test("nothing usable extracts to nothing", () => {
    expect(extractCardSource("")).toBe("");
    expect(extractCardSource("   \n\n  ")).toBe("");
  });

  /* --- the ways a naive fence match returns the wrong module ---------- */

  /** A card that teaches markdown: it carries fences of its own. */
  const FENCE_CARD = `import { useState } from "react";
import { CardShell, Button, useCard } from "@skillcard/kit";

const HINT = "wrap the answer in \`\`\`js fences";

const SYSTEM = \`Reply with a fenced block:
\\\`\\\`\\\`js
answer();
\\\`\\\`\\\`\`;

export default function Card() {
  const { complete } = useCard();
  const [seen, setSeen] = useState(false);
  return (
    <CardShell title={HINT}>
      <pre>{SYSTEM}</pre>
      <Button onClick={() => (seen ? complete({ grade: "good" }) : setSeen(true))}>
        {seen ? "Continue" : "Show"}
      </Button>
    </CardShell>
  );
}`;

  test("a fence embedded in the card's own strings does not truncate it", () => {
    // The old non-greedy `/```[\s\S]*?```/` closed on the ``` inside HINT and
    // handed back a fragment that still began with `import`.
    const extracted = extractCardSource("```tsx\n" + FENCE_CARD + "\n```");
    expect(extracted).toBe(FENCE_CARD);
    expect(extracted).toContain("export default function Card()");
  });

  test("the card wins over a longer illustrative snippet that follows it", () => {
    const alternative = [
      "function withReducer(state, action) {",
      ...Array.from({ length: 40 }, (_, i) => `  // step ${i} of a much longer sketch`),
      "  return state;",
      "}",
    ].join("\n");
    const reply =
      "The card:\n\n```tsx\n" +
      CARD +
      "\n```\n\nIf you would rather use a reducer:\n\n```tsx\n" +
      alternative +
      "\n```\n";
    // Longest-block-wins used to save the alternative in the card's place.
    expect(alternative.length).toBeGreaterThan(CARD.length);
    expect(extractCardSource(reply)).toBe(CARD);
  });

  test("with two real candidates the last complete one wins", () => {
    const first = 'import { useCard } from "@skillcard/kit";\nexport default function A() { return null; }';
    const reply = "```tsx\n" + first + "\n```\n\nActually, better:\n\n```tsx\n" + CARD + "\n```";
    expect(extractCardSource(reply)).toBe(CARD);
  });

  test("four backticks wrapping three unwrap to the module", () => {
    const reply = "````md\n```tsx\n" + CARD + "\n```\n````";
    expect(extractCardSource(reply)).toBe(CARD);
  });

  test("a closing fence must be at line start and long enough", () => {
    // An indented ``` inside a template literal is not a closing fence.
    const inner = 'const md = `\n    ```\n    code\n    ```\n`;\n' + CARD;
    expect(extractCardSource("```tsx\n" + inner + "\n```")).toBe(inner);
  });

  test("a module whose first line is not in MODULE_START survives a fence", () => {
    const declared = `declare const __DEV__: boolean;\n${CARD}`;
    expect(extractCardSource("```tsx\n" + declared + "\n```")).toBe(declared);
    expect(extractCardSource(`Here you go:\n\n${declared}`)).toBe(declared);
  });

  test("a decorated first line is not sliced away", () => {
    const decorated = `@observer\nclass Store {}\n\n${CARD}`;
    expect(extractCardSource(`Sure:\n\n${decorated}`)).toBe(decorated);
  });

  test("a reply with no module at all is empty, not prose", () => {
    expect(extractCardSource("I can't build that card, sorry.")).toBe("");
    expect(extractCardSource("```text\nnot a module\n```")).toBe("");
  });

  test("a preamble that is itself code raises instead of truncating", () => {
    const reply =
      "I'll start with the shell:\n\n    return <CardShell title=\"Q\" />;\n\n" +
      `Now the whole card:\n\n${CARD}`;
    expect(() => extractCardSource(reply)).toThrow(/card\.tsx/);
  });
});

describe("checkReactSource", () => {
  test("a well-formed card has no problems", () => {
    expect(checkReactSource(CARD)).toEqual([]);
  });

  test("`export { Card as default }` counts as a default export", () => {
    const source = CARD.replace("export default function Card()", "function Card()") +
      "\nexport { Card as default };";
    expect(checkReactSource(source)).toEqual([]);
  });

  test("a module with no default export is reported", () => {
    const source = CARD.replace("export default function Card()", "function Card()");
    const problems = checkReactSource(source);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("default export");
  });

  test("a card that never completes is reported", () => {
    const problems = checkReactSource(NEVER_COMPLETES);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("complete()");
  });

  test("an onComplete prop is not a call to complete()", () => {
    const source = `export default function Card({ onComplete }) {
  return <button onClick={onComplete}>Done</button>;
}`;
    expect(checkReactSource(source)).toEqual([
      expect.stringContaining("complete()"),
    ]);
  });

  test("both failures are reported together", () => {
    expect(checkReactSource("const x = 1;\n")).toHaveLength(2);
  });

  /* --- complete: reference forms pass, comments and strings do not ---- */

  test("passing complete by reference counts", () => {
    const source = `import { SelfGrade, useCard } from "@skillcard/kit";

export default function Card() {
  const { complete } = useCard();
  return <SelfGrade onGrade={complete} />;
}`;
    expect(checkReactSource(source)).toEqual([]);
  });

  test("a renamed destructure counts", () => {
    const source = `import { useCard } from "@skillcard/kit";

export default function Card() {
  const { complete: finish } = useCard();
  return <button onClick={() => finish({ grade: "good" })}>Done</button>;
}`;
    expect(checkReactSource(source)).toEqual([]);
  });

  test("a card that reaches complete through the hook object counts", () => {
    const source = `import { useCard } from "@skillcard/kit";

export default function Card() {
  const card = useCard();
  return <button onClick={() => card.complete({ grade: "good" })}>Done</button>;
}`;
    expect(checkReactSource(source)).toEqual([]);
  });

  test("complete() only in a comment is not a call", () => {
    const source = `export default function Card() {
  // TODO: call complete({ grade: "good" }) once the answer is graded
  /* complete() goes here */
  return <div>soon</div>;
}`;
    expect(checkReactSource(source)).toEqual([
      expect.stringContaining("complete()"),
    ]);
  });

  test("complete() only inside a string is not a call", () => {
    const source = `export default function Card() {
  const LESSON = "every card ends by calling complete({ grade })";
  const SAMPLE = \`function done() { return complete(); }\`;
  return <pre>{LESSON}{SAMPLE}</pre>;
}`;
    expect(checkReactSource(source)).toEqual([
      expect.stringContaining("complete()"),
    ]);
  });

  test("an apostrophe in JSX text does not blind the check", () => {
    const source = `import { useCard } from "@skillcard/kit";

export default function Card() {
  const { complete } = useCard();
  return (
    <div>
      <p>Don't stop until you're done — it's the last one.</p>
      <button onClick={() => complete({ grade: "good" })}>Done</button>
    </div>
  );
}`;
    expect(checkReactSource(source)).toEqual([]);
  });

  test("a card that truly never references complete is reported once", () => {
    const source = `export default function Card() {
  return <div>Just a picture.</div>;
}`;
    expect(checkReactSource(source)).toEqual([
      expect.stringContaining("complete()"),
    ]);
  });

  /* --- self-containment, matching the html checks --------------------- */

  const selfContained = (body: string) =>
    checkReactSource(
      `import { useCard } from "@skillcard/kit";\n\nexport default function Card() {\n` +
        `  const { complete } = useCard();\n${body}\n}`,
    );

  test("a remote image is an external reference", () => {
    const problems = selfContained(
      '  return <img src="https://cdn.example.com/cat.png" onClick={complete} />;',
    );
    expect(problems).toContain(
      'external reference "https://cdn.example.com/cat.png" — cards must be self-contained',
    );
  });

  test("a protocol-relative URL is an external reference", () => {
    expect(selfContained('  const cdn = "//cdn.example.com/a.js";\n  return <b onClick={complete}>{cdn}</b>;'))
      .toEqual([
        expect.stringContaining("external reference"),
      ]);
  });

  test("fetch is rejected, and so are the other network APIs", () => {
    expect(
      selfContained("  fetch(endpoint).then(complete);"),
    ).toEqual([expect.stringContaining("fetch()")]);
    expect(
      selfContained("  const s = new WebSocket(endpoint);\n  s.onopen = complete;"),
    ).toEqual([expect.stringContaining("WebSocket")]);
    expect(
      selfContained("  navigator.sendBeacon(endpoint, answers);\n  complete();"),
    ).toEqual([expect.stringContaining("sendBeacon")]);
  });

  test("an off-origin CSS url() and @import use the html wording", () => {
    const problems = selfContained(
      '  return <div style={{ background: "url(https://cdn.example.com/bg.png)" }} onClick={complete} />;',
    );
    expect(problems).toContain(
      "a CSS url() points off-origin — embed the asset as a data: URI",
    );
    expect(selfContained('  const css = "@import url(https://x.example.com/a.css);";\n  return <style onClick={complete}>{css}</style>;'))
      .toContain("@import is not available in the sandbox — inline the CSS");
  });

  test("an off-origin module import is reported", () => {
    expect(
      selfContained('  void import("https://esm.sh/lodash");\n  return <b onClick={complete} />;'),
    ).toContain("a module import points off-origin — inline the code");
  });

  test("data: URIs, fragments and the SVG namespace are fine", () => {
    expect(
      selfContained(
        '  return (\n    <svg xmlns="http://www.w3.org/2000/svg" onClick={complete}>\n' +
          '      <use xlinkHref="#dot" />\n' +
          '      <image href="data:image/png;base64,iVBORw0KGgo=" />\n' +
          "    </svg>\n  );",
      ),
    ).toEqual([]);
  });

  test("a URL only mentioned in a comment is inert", () => {
    expect(
      selfContained(
        "  // see https://react.dev/reference/react/useState for the rules\n" +
          "  return <b onClick={complete}>ok</b>;",
      ),
    ).toEqual([]);
  });

  test("the demo deck's own cards are still self-contained", () => {
    for (const file of readdirSync(join(PATHS.decks, "demo", "cards"))) {
      const path = join(PATHS.decks, "demo", "cards", file, "card.tsx");
      if (!existsSync(path)) continue;
      expect({ file, problems: checkReactSource(readFileSync(path, "utf8")) }).toEqual({
        file,
        problems: [],
      });
    }
  });
});

/* ------------------------------------------------------------------ */

const BRIEF: CardBrief = {
  title: "Checks fixture",
  objective: "Prove the checks run.",
  archetype: "flip",
  scheduling: "srs",
  topic: "testing",
  tags: [],
  interactionSpec: "",
  rubric: "",
  randomization: "",
  llm: false,
  intervalDays: 0,
};

const GENERATOR: CardGenerator = {
  userPrompt: "a test card",
  brief: BRIEF,
  model: "test",
  createdAt: "2026-01-01T00:00:00Z",
};

function meta(): CardMeta {
  return metaFromBrief(BRIEF, GENERATOR);
}

describe("metaFromBrief", () => {
  test("everything generated is a react card", () => {
    expect(meta().format).toBe("react");
    expect(meta().libs).toBeUndefined();
  });
});

describe("buildAndCheckCard", () => {
  test("a good card compiles and reports nothing", async () => {
    const m = meta();
    const { problems, compiled } = await buildAndCheckCard(m, CARD);
    expect(problems).toEqual([]);
    expect(compiled?.js).toContain("__SC_CARD");
    expect(m.libs).toBeUndefined();
  });

  test("libs come from the compiler, not from the brief", async () => {
    const m = meta();
    const source = CARD.replace(
      'import { useState } from "react";',
      'import { useState } from "react";\nimport * as THREE from "three";\nconst renderer = typeof THREE.Scene;',
    );
    const { problems, compiled } = await buildAndCheckCard(m, source);
    expect(problems).toEqual([]);
    expect(compiled?.libs).toEqual(["three"]);
    expect(m.libs).toEqual(["three"]);
  });

  test("a disallowed import becomes the leading problem, verbatim", async () => {
    const source = `import lodash from "lodash";\n${CARD}`;
    const { problems, compiled } = await buildAndCheckCard(meta(), source);
    expect(compiled).toBeNull();
    expect(problems[0]).toContain('"lodash"');
    expect(problems[0]).toContain("@skillcard/kit");
  });

  test("a syntax error is reported as a build failure", async () => {
    const { problems, compiled } = await buildAndCheckCard(
      meta(),
      "export default function Card( {\n  return <div>;\n}\n",
    );
    expect(compiled).toBeNull();
    expect(problems[0]).toContain("card.tsx did not compile");
  });

  test("static problems and a build failure surface together", async () => {
    const { problems } = await buildAndCheckCard(meta(), 'import x from "lodash";\n');
    expect(problems.length).toBeGreaterThanOrEqual(3);
    expect(problems[0]).toContain("lodash");
    expect(problems.some((p) => p.includes("default export"))).toBe(true);
    expect(problems.some((p) => p.includes("complete()"))).toBe(true);
  });
});

describe("token usage normalization", () => {
  /** The AI SDK shape when the provider sent no `raw` object. */
  const usage = {
    inputTokens: 1000,
    outputTokens: 50,
    inputTokenDetails: { cacheReadTokens: 600, cacheWriteTokens: 300 },
  };

  test("the wire event and the trace agree with no noCacheTokens", () => {
    // Both used to read the same object and report a different input count:
    // 1000 on the wire (cache inclusive) against 100 in the trace.
    expect(wireUsage(usage as never)).toEqual({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 300,
    });
    expect(usageDetails(usage)).toEqual({
      input: 100,
      output: 50,
      total: 150,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 300,
    });
  });

  test("noCacheTokens is used verbatim when the provider sends it", () => {
    const exact = {
      ...usage,
      inputTokenDetails: { ...usage.inputTokenDetails, noCacheTokens: 120 },
    };
    expect(wireUsage(exact as never)).toMatchObject({ input_tokens: 120 });
    expect(usageDetails(exact)).toMatchObject({ input: 120, total: 170 });
  });

  test("the provider's own object still goes to the card untouched", () => {
    const raw = { input_tokens: 7, output_tokens: 3 };
    expect(wireUsage({ ...usage, raw } as never)).toBe(raw);
    expect(usageDetails(raw)).toEqual({ input: 7, output: 3, total: 10 });
  });
});

describe("checkCard picks its checks by format", () => {
  const LEGACY = `<!doctype html><html><body><script>
    parent.postMessage({ type: "card:ready" }, "*");
    parent.postMessage({ type: "card:complete" }, "*");
  </script></body></html>`;

  test("react cards are checked as modules", () => {
    expect(checkCard(meta(), CARD)).toEqual([]);
    expect(checkCard(meta(), LEGACY).length).toBeGreaterThan(0);
  });

  test("cards with no format are still checked as HTML documents", () => {
    const legacyMeta = meta();
    delete legacyMeta.format;
    expect(checkCard(legacyMeta, LEGACY)).toEqual([]);
    expect(checkCard(legacyMeta, CARD).length).toBeGreaterThan(0);
  });

  test("buildAndCheckCard runs exactly checkCard's react checks", async () => {
    // One composition point: a check added to the react branch has to show up
    // in the path /keep and the generator actually take.
    const source = NEVER_COMPLETES;
    const m = meta();
    const { problems, compiled } = await buildAndCheckCard(m, source);
    expect(compiled).not.toBeNull();
    expect(problems).toEqual(checkCard(m, source));
    expect(problems).toEqual([expect.stringContaining("complete()")]);
  });
});

describe("renderComponentCatalogue", () => {
  const catalogue = renderComponentCatalogue();

  test("every manifest entry reaches the prompt", () => {
    for (const entry of KIT_MANIFEST) {
      expect(catalogue).toContain(entry.signature);
      expect(catalogue).toContain(entry.summary);
    }
    expect(catalogue).toContain("### Hooks");
    expect(catalogue).toContain("### Components");
  });

  test("the manifest documents only names the kit actually exports", () => {
    const exported = new Set(Object.keys(kit));
    const missing = KIT_MANIFEST.map((e) => e.name).filter(
      (name) => !exported.has(name),
    );
    expect(missing).toEqual([]);
  });

  test("every exported component and hook is documented", () => {
    // Types are erased, so what is left on the namespace is the runtime API.
    const undocumented = Object.keys(kit).filter(
      (name) => !KIT_MANIFEST.some((entry) => entry.name === name),
    );
    expect(undocumented).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* view_component                                                       */
/* ------------------------------------------------------------------ */

describe("viewKitSource", () => {
  test("every manifest entry resolves to a file that defines it", () => {
    for (const entry of KIT_MANIFEST) {
      const result = viewKitSource(entry.name);
      expect({ name: entry.name, ok: result.ok }).toEqual({
        name: entry.name,
        ok: true,
      });
      expect(result.path).toBe(`src/kit/${entry.file}`);
      // The header names the file, and the body actually contains the export.
      expect(result.text.startsWith(`// src/kit/${entry.file}`)).toBe(true);
      expect(result.text).toContain(`export function ${entry.name}`);
    }
  });

  test("the source is the real file, not a summary of it", () => {
    const result = viewKitSource("CodeRunner");
    const file = readFileSync(
      join(PATHS.root, "src", "kit", "components", "CodeRunner.tsx"),
      "utf8",
    );
    expect(result.text.endsWith(file)).toBe(true);
    // What the catalogue could never carry: the actual prop names.
    expect(result.text).toContain("functionName");
    expect(result.text).toContain("timeoutMs");
  });

  test("sloppy names still resolve", () => {
    for (const written of [
      "<CodeRunner>",
      "CodeRunner.tsx",
      "components/CodeRunner.tsx",
      "coderunner",
    ]) {
      const result = viewKitSource(written);
      expect(result.ok).toBe(true);
      expect(result.name).toBe("CodeRunner");
    }
  });

  test("an unknown name is a self-correcting result, not a throw", () => {
    const result = viewKitSource("Flashcard");
    expect(result.ok).toBe(false);
    expect(result.path).toBeUndefined();
    expect(result.text).toContain('No kit export named "Flashcard"');
    // The model has to be able to fix itself from the result alone.
    for (const entry of KIT_MANIFEST) {
      expect(result.text).toContain(entry.name);
    }
  });

  test("a manifest entry pointing at a missing file degrades to advice", () => {
    const result = viewKitSource(
      "Ghost",
      [
        {
          name: "Ghost",
          kind: "component",
          file: "components/Ghost.tsx",
          signature: "<Ghost />",
          summary: "Not on disk.",
        },
      ],
      join(PATHS.root, "src", "kit"),
    );
    expect(result.ok).toBe(false);
    expect(result.path).toBe("src/kit/components/Ghost.tsx");
    expect(result.text).toContain("could not be read");
  });
});

describe("viewComponentTool", () => {
  /** A TraceSpan that records what was traced, instead of exporting it. */
  function recorder() {
    const children: Array<{ name: string; input: unknown; end?: unknown }> = [];
    const span: TraceSpan = {
      child(name, attributes) {
        const entry = { name, input: attributes?.input };
        children.push(entry);
        return {
          ...span,
          end: (ended) => {
            (entry as { end?: unknown }).end = ended;
          },
        };
      },
      generation: () => span,
      update: () => {},
      fail: () => {},
      end: () => {},
      activate: (fn) => fn(),
    };
    return { span, children };
  }

  /** The executor is synchronous and returns a string; the SDK types allow more. */
  async function run(span: TraceSpan, name: string): Promise<string> {
    const result = await viewComponentTool(span).execute({ name }, {} as never);
    expect(typeof result).toBe("string");
    return result as string;
  }

  test("executing the tool returns the source and traces the lookup", async () => {
    const { span, children } = recorder();
    const output = await run(span, "Button");

    expect(output).toContain("// src/kit/components/Button.tsx");
    expect(output).toContain("export function Button");

    expect(children).toHaveLength(1);
    expect(children[0]!.name).toBe("view_component");
    expect(children[0]!.input).toEqual({ name: "Button" });
    const ended = children[0]!.end as {
      output: string;
      metadata: { ok: boolean; path: string; resolved: string; chars: number };
    };
    expect(ended.metadata.ok).toBe(true);
    expect(ended.metadata.resolved).toBe("Button");
    expect(ended.metadata.path).toBe("src/kit/components/Button.tsx");
    expect(ended.metadata.chars).toBe(output.length);
  });

  test("an unknown name is traced as a warning and answered, not thrown", async () => {
    const { span, children } = recorder();
    const output = await run(span, "Nope");

    expect(output).toContain("No kit export named");
    const ended = children[0]!.end as {
      level: string;
      metadata: { ok: boolean; resolved: null; path: null };
    };
    expect(ended.level).toBe("WARNING");
    expect(ended.metadata).toMatchObject({ ok: false, resolved: null, path: null });
  });
});
