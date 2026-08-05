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
import {
  WORKER_SRC,
  executeRun,
  runCasesInline,
} from "./components/CodeRunner";
import type {
  RunRequest,
  SpawnedWorker,
  WorkerLike,
} from "./components/CodeRunner";
import { focusOnButton, typingInAField } from "./keys";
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

/**
 * The **worker** path — CodeRunner's default, and until now the untested one.
 *
 * There is no DOM here, so the runner takes its worker from an injectable
 * `spawn`. The double below is not a mock of the grading: it actually evaluates
 * `WORKER_SRC` (the same string the component turns into a blob URL) and
 * structured-clones every message in both directions, exactly as a browser
 * would. That is what makes these tests a drift guard — the semantics they
 * assert are the ones the worker really implements.
 */
describe("CodeRunner's worker runner", () => {
  interface Fake {
    spawn: () => SpawnedWorker;
    /** How many workers were asked for — a latched fallback must ask only once. */
    spawns: number;
    releases: number;
  }

  /** @param mute — a worker that boots but never answers, for the timeout path. */
  function fakeWorker(mute = false): Fake {
    const fake: Fake = {
      spawns: 0,
      releases: 0,
      spawn(): SpawnedWorker {
        fake.spawns += 1;
        let alive = true;

        const scope = {
          onmessage: null as ((event: { data: unknown }) => void) | null,
          postMessage(data: unknown) {
            // The browser clones on the way out too; a non-cloneable return
            // value must hit the worker's own JSON fallback, not this test.
            const cloned = structuredClone(data);
            queueMicrotask(() => {
              if (alive) worker.onmessage?.({ data: cloned });
            });
          },
        };
        // `self` inside WORKER_SRC resolves to the parameter, not the global.
        new Function("self", WORKER_SRC)(scope);

        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(data: unknown) {
            // Throws DataCloneError for anything structured clone refuses —
            // synchronously, in the caller, which is the whole point.
            const cloned = structuredClone(data);
            queueMicrotask(() => {
              if (alive && !mute) scope.onmessage?.({ data: cloned });
            });
          },
          terminate() {
            alive = false;
          },
        };

        return {
          worker,
          release() {
            alive = false;
            fake.releases += 1;
          },
        };
      },
    };
    return fake;
  }

  const ROTATE = `function rotate(nums, k) {
    nums.splice(0, nums.length, ...nums.slice(k), ...nums.slice(0, k));
    return nums;
  }`;

  function request(over: Partial<RunRequest> = {}): RunRequest {
    return {
      source: ROTATE,
      functionName: "rotate",
      cases: [
        { args: [[1, 2, 3, 4], 1], expected: [2, 3, 4, 1] },
        { args: [[9, 8], 0], expected: [9, 8] },
      ],
      timeoutMs: 50,
      ...over,
    };
  }

  test("grades a run with exactly the semantics of the inline path", async () => {
    const fake = fakeWorker();
    const viaWorker = await executeRun(request(), { spawn: fake.spawn });
    const viaInline = await executeRun(request(), {
      workerBroken: { current: true },
    });

    expect(viaWorker.kind).toBe("graded");
    expect(viaInline.kind).toBe("graded");
    if (viaWorker.kind !== "graded" || viaInline.kind !== "graded") return;
    expect(viaWorker.runner).toBe("worker");
    expect(viaInline.runner).toBe("inline");
    // Value, mutation detection and throw capture all come from the one
    // `executeCases` both paths run, so this equality is not a coincidence.
    expect(viaWorker.raw).toEqual(viaInline.raw);
    expect(viaWorker.raw[0].value).toEqual([2, 3, 4, 1]);
    expect(viaWorker.raw[0].mutated).toBe(true);
    expect(viaWorker.raw[1].mutated).toBe(false);
    expect(fake.releases).toBe(1);
  });

  test("reports a throwing case from the worker without losing the others", async () => {
    const fake = fakeWorker();
    const outcome = await executeRun(
      request({
        source: `function rotate(nums, k) { if (k === 0) throw new Error("nope"); return nums; }`,
      }),
      { spawn: fake.spawn },
    );
    expect(outcome.kind).toBe("graded");
    if (outcome.kind !== "graded") return;
    expect(outcome.raw[0].value).toEqual([1, 2, 3, 4]);
    expect(outcome.raw[1].threw).toContain("nope");
  });

  test("the worker's fatal messages match the inline path word for word", async () => {
    const fake = fakeWorker();
    for (const source of ["function rotate( {", "const x = 1;"]) {
      const worker = await executeRun(request({ source }), { spawn: fake.spawn });
      const inline = await executeRun(request({ source }), {
        workerBroken: { current: true },
      });
      expect(worker.kind).toBe("fatal");
      expect(worker).toEqual(inline);
    }
  });

  /**
   * The regression this suite exists for. `debounce(fn, ms)` — the shape of one
   * of this repo's own generated samples — hands the runner a function-valued
   * argument, which structured clone refuses. The throw used to escape `run()`
   * after the timeout had been armed, so the learner was told their code had an
   * infinite loop while the worker sat there having never been given any work.
   */
  test("a function-valued argument falls back to inline, not a phantom timeout", async () => {
    const fake = fakeWorker();
    const workerBroken = { current: false };
    const req: RunRequest = {
      source: `function debounce(fn, ms) { return function () { return fn() + ms; }; }`,
      functionName: "debounce",
      cases: [{ args: [() => 40, 2] }],
      // Shorter than this test takes to finish: if the timer were armed for a
      // run that never started, the fatal would win the race.
      timeoutMs: 1,
    };

    const outcome = await executeRun(req, { spawn: fake.spawn, workerBroken });
    expect(outcome.kind).toBe("graded");
    if (outcome.kind !== "graded") return;
    expect(outcome.runner).toBe("inline");
    expect(outcome.raw[0].threw).toBeNull();
    expect((outcome.raw[0].value as () => number)()).toBe(42);
    // The worker was released rather than left running, and the failure latched.
    expect(fake.releases).toBe(1);
    expect(workerBroken.current).toBe(true);

    // Long enough for the (never-armed) timer to have fired, then run again:
    // the latch means no second worker is even spawned.
    await new Promise((r) => setTimeout(r, 20));
    const again = await executeRun(req, { spawn: fake.spawn, workerBroken });
    expect(again.kind).toBe("graded");
    expect(fake.spawns).toBe(1);
  });

  test("a worker that never answers still times out", async () => {
    const fake = fakeWorker(true);
    const outcome = await executeRun(request({ timeoutMs: 10 }), {
      spawn: fake.spawn,
    });
    expect(outcome.kind).toBe("fatal");
    if (outcome.kind !== "fatal") return;
    expect(outcome.message).toContain("did not finish within");
    expect(fake.releases).toBe(1);
  });

  test("an environment with no worker at all falls through to inline", async () => {
    const workerBroken = { current: false };
    const outcome = await executeRun(request(), {
      workerBroken,
      spawn: () => {
        throw new Error("blob workers are blocked here");
      },
    });
    expect(outcome.kind).toBe("graded");
    if (outcome.kind !== "graded") return;
    expect(outcome.runner).toBe("inline");
    expect(workerBroken.current).toBe(true);
  });
});

/**
 * Every component that binds a bare key shares one answer to "is the learner
 * typing?" — three hand-rolled copies of it used to disagree about `<select>`
 * and contentEditable, so digits 1–4 were stolen out of a `<select>` in
 * `SelfGrade` but not in `ChoiceGroup`.
 */
describe("keyboard-shortcut guards", () => {
  function withFocus<T>(el: unknown, fn: () => T): T {
    const previous = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { activeElement: el };
    try {
      return fn();
    } finally {
      (globalThis as { document?: unknown }).document = previous;
    }
  }

  test("every field a learner types into suppresses bare-key shortcuts", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(withFocus({ tagName }, typingInAField)).toBe(true);
    }
    expect(
      withFocus({ tagName: "DIV", isContentEditable: true }, typingInAField),
    ).toBe(true);
  });

  test("ordinary elements do not", () => {
    expect(withFocus({ tagName: "BUTTON" }, typingInAField)).toBe(false);
    expect(
      withFocus({ tagName: "DIV", isContentEditable: false }, typingInAField),
    ).toBe(false);
    expect(withFocus(null, typingInAField)).toBe(false);
  });

  test("only RevealPanel's extra guard cares about a focused button", () => {
    expect(withFocus({ tagName: "BUTTON" }, focusOnButton)).toBe(true);
    expect(withFocus({ tagName: "INPUT" }, focusOnButton)).toBe(false);
  });
});
