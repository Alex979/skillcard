/**
 * `bun test src/kit/kit.test.tsx`
 *
 * Renders every kit component through `react-dom/server`. There is no DOM in
 * bun test, so this cannot exercise clicks or the bridge — what it does prove is
 * that the components mount, that `useCard()` reaches the provider, and that
 * everything paints with `sc-*` classes rather than Tailwind utilities (which
 * would silently render unstyled inside a card frame).
 */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { HostInitPayload } from "../shared/types";
import { CardProvider, useCard } from "./context";
import { runCasesInline } from "./components/CodeRunner";
import type { CodeCase } from "./index";
import {
  Button,
  CardShell,
  ChoiceGroup,
  CodeRunner,
  Feedback,
  FreeResponse,
  LlmStream,
  RevealPanel,
  SelfGrade,
  mulberry32,
} from "./index";

const INIT: HostInitPayload = {
  sessionId: "s_test",
  seed: 12345,
  theme: { "--sc-accent": "#ff0000" },
  meta: {
    id: "demo-card",
    specVersion: 1,
    title: "Demo card",
    topic: "Testing",
    scheduling: "srs",
    format: "react",
    llm: { enabled: true },
    grading: { rubric: "Mentions the closure." },
  },
};

function render(node: React.ReactNode, init: HostInitPayload | null = INIT) {
  return renderToStaticMarkup(<CardProvider init={init}>{node}</CardProvider>);
}

describe("useCard", () => {
  test("exposes the host:init payload and a seeded rand()", () => {
    let seen: ReturnType<typeof useCard> | null = null;
    function Probe() {
      seen = useCard();
      return null;
    }
    render(<Probe />);
    expect(seen!.meta.id).toBe("demo-card");
    expect(seen!.seed).toBe(12345);
    expect(seen!.sessionId).toBe("s_test");
    expect(seen!.llmEnabled).toBe(true);
    expect(seen!.gradingEnabled).toBe(true);
    expect(seen!.rand()).toBe(mulberry32(12345)());
  });

  test("falls back to a usable meta when host:init never arrives", () => {
    let seen: ReturnType<typeof useCard> | null = null;
    function Probe() {
      seen = useCard();
      return null;
    }
    render(<Probe />, null);
    expect(seen!.seed).toBe(1);
    expect(seen!.llmEnabled).toBe(false);
    expect(seen!.gradingEnabled).toBe(false);
  });

  test("throws a card-author-shaped error outside the runtime", () => {
    function Probe() {
      useCard();
      return null;
    }
    expect(() => renderToStaticMarkup(<Probe />)).toThrow(
      /must be the default export of card.tsx/,
    );
  });
});

describe("components", () => {
  test("CardShell defaults its eyebrow to meta.topic", () => {
    const html = render(<CardShell title="What is a closure?">body</CardShell>);
    expect(html).toContain('<main class="sc-shell">');
    expect(html).toContain('<div class="sc-eyebrow">Testing</div>');
    expect(html).toContain('<h1 class="sc-title">What is a closure?</h1>');
  });

  test("Button variants map onto the token-only classes", () => {
    expect(render(<Button variant="primary">Go</Button>)).toContain(
      'class="sc-btn sc-btn--primary"',
    );
    expect(render(<Button variant="ghost" small>Go</Button>)).toContain(
      'class="sc-btn sc-btn--ghost sc-btn--sm"',
    );
  });

  test("Feedback carries a tone and always shows a body", () => {
    const html = render(<Feedback tone="wrong">It swaps the arguments.</Feedback>);
    expect(html).toContain("sc-feedback sc-feedback--wrong");
    expect(html).toContain("Not quite");
    expect(html).toContain("It swaps the arguments.");
  });

  test("ChoiceGroup numbers its options and marks the revealed answer", () => {
    const choices = [
      { id: "a", label: "First", correct: true },
      { id: "b", label: "Second" },
    ];
    const html = render(
      <ChoiceGroup choices={choices} value="b" revealed onPick={() => {}} />,
    );
    expect(html).toContain("sc-choice--correct");
    expect(html).toContain("sc-choice--incorrect");
    expect(html).toContain("✓");
    expect(html).toContain("✗");
  });

  test("RevealPanel hides its content behind a button", () => {
    const hidden = render(<RevealPanel>The answer</RevealPanel>);
    expect(hidden).not.toContain("The answer");
    expect(hidden).toContain("Show answer");
    const shown = render(<RevealPanel revealed>The answer</RevealPanel>);
    expect(shown).toContain("The answer");
  });

  test("SelfGrade renders the four grades in scheduler order", () => {
    const html = render(<SelfGrade onGrade={() => {}} />);
    for (const [i, grade] of ["again", "hard", "good", "easy"].entries()) {
      expect(html).toContain(`sc-grade__btn--${grade}`);
      expect(html).toContain(`${i + 1} · ${grade}`);
    }
  });

  test("CodeRunner seeds the editor and rejects a bad function name", () => {
    const html = render(
      <CodeRunner functionName="rotate" cases={[{ args: [[1, 2], 1], expected: [2, 1] }]} />,
    );
    expect(html).toContain("sc-editor");
    expect(html).toContain("function rotate()");
    expect(html).toContain("Run tests");
    expect(() =>
      render(<CodeRunner functionName="not an identifier" cases={[]} />),
    ).toThrow(/not a JavaScript identifier/);
  });

  test("CodeRunner freezes editor, Run and Show solution when disabled", () => {
    const html = render(
      <CodeRunner
        functionName="rotate"
        solution="function rotate() {}"
        disabled
        cases={[{ args: [[1, 2], 1], expected: [2, 1] }]}
      />,
    );
    // Three disabled controls: the textarea, Run tests, Show solution.
    expect(html.match(/disabled=""/g)).toHaveLength(3);
  });

  test("FreeResponse starts with a disabled submit and no verdict", () => {
    const html = render(<FreeResponse onDone={() => {}} />);
    expect(html).toContain("sc-editor");
    expect(html).toContain("Ctrl/⌘ + Enter submits.");
    expect(html).toContain("disabled");
    expect(html).not.toContain("sc-feedback");
  });

  test("LlmStream renders nothing until there is something to say", () => {
    expect(
      render(<LlmStream state={{ text: "", streaming: false, error: null }} />),
    ).toBe("");
    expect(
      render(<LlmStream state={{ text: "hi", streaming: true, error: null }} />),
    ).toContain("sc-stream--live");
    expect(
      render(<LlmStream state={{ text: "", streaming: false, error: "boom" }} />),
    ).toContain("boom");
  });

  test("no component leaks a Tailwind utility class into a card", () => {
    const html = [
      render(<CardShell title="t">x</CardShell>),
      render(<Button>x</Button>),
      render(<Feedback tone="right">x</Feedback>),
      render(<SelfGrade onGrade={() => {}} />),
      render(<FreeResponse onDone={() => {}} />),
    ].join("");
    for (const cls of html.match(/class="([^"]*)"/g) ?? []) {
      for (const name of cls.slice(7, -1).split(/\s+/).filter(Boolean)) {
        expect(name.startsWith("sc-")).toBe(true);
      }
    }
  });
});

/**
 * The inline path is CodeRunner's fallback when a sandbox refuses blob-URL
 * workers, and it is the one place learner code touches the card's own objects
 * directly — the worker path is isolated for free by structured clone across
 * `postMessage`. Driving it here needs no DOM, which is the reason it is a
 * module-level function.
 */
describe("CodeRunner's inline runner", () => {
  /** Rotates in place: destroys the array it was handed. */
  const mutating = (...args: unknown[]): unknown => {
    const nums = args[0] as number[];
    const k = args[1] as number;
    nums.splice(0, nums.length, ...nums.slice(k), ...nums.slice(0, k));
    return nums;
  };

  test("a mutating solution cannot corrupt the cases it ran against", () => {
    const cases: CodeCase[] = [
      { args: [[1, 2, 3, 4], 1], expected: [2, 3, 4, 1], noMutate: true },
      { args: [[9, 8], 0], expected: [9, 8], noMutate: true },
    ];
    const before = JSON.stringify(cases);

    const first = runCasesInline(mutating, cases);
    const second = runCasesInline(mutating, cases);

    // The nested arrays inside `args` are the card's, and `expected` was
    // computed from them — a shallow copy would have handed them to the
    // learner's code and let it rewrite the test suite from under itself.
    expect(JSON.stringify(cases)).toBe(before);
    // So the second run sees exactly what the first one saw.
    expect(second).toEqual(first);
    expect(first[0].value).toEqual([2, 3, 4, 1]);
    expect(first[0].mutated).toBe(true);
  });

  test("a throwing case is reported rather than killing the run", () => {
    const results = runCasesInline(
      (...args: unknown[]) => {
        if (args[0] === 0) throw new Error("nope");
        return args[0];
      },
      [{ args: [0] }, { args: [7] }],
    );
    expect(results[0].threw).toContain("nope");
    expect(results[1].value).toBe(7);
  });
});
