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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildAndCheckCard,
  checkCard,
  checkReactSource,
  extractCardSource,
  metaFromBrief,
  viewComponentTool,
} from "./generate";
import { PATHS } from "./paths";
import { renderComponentCatalogue, viewKitSource } from "./prompts";
import type { TraceSpan } from "./telemetry";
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
    const source = CARD.replace("complete({ grade: \"good\" })", "setSeen(true)");
    const problems = checkReactSource(source);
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
