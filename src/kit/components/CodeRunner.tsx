import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "./Button";

export interface CodeCase {
  /** Human label; defaults to `fn(arg, arg)` rendered from `args`. */
  label?: string;
  /** Arguments the learner's function is called with. Must be structured-cloneable. */
  args: unknown[];
  /** Expected return value, compared structurally when no `check` is given. */
  expected?: unknown;
  /** Fail the case if the learner's function mutated its arguments. */
  noMutate?: boolean;
}

export interface CodeCaseOutcome {
  index: number;
  label: string;
  ok: boolean;
  /** Why it passed or failed, already phrased for the learner. */
  detail: string;
  value: unknown;
  threw: string | null;
  mutated: boolean;
}

export interface CodeRunSummary {
  passed: number;
  total: number;
  allPassed: boolean;
  /** Which execution path ran the code; the inline one has no timeout. */
  runner: "worker" | "inline";
  results: CodeCaseOutcome[];
  /** The learner's source at the moment of the run. */
  source: string;
}

export interface CodeRunnerProps {
  /** Name of the function the learner must define, e.g. `"rotate"`. */
  functionName: string;
  starter?: string;
  cases: CodeCase[];
  /** Custom check: return `true` to pass, or a string explaining the failure. */
  check?: (value: unknown, testCase: CodeCase, index: number) => boolean | string;
  /** Worker kill switch, in ms. Default 2000. */
  timeoutMs?: number;
  /** Shown by a "Show solution" button; omit the prop to hide the button. */
  solution?: string;
  runLabel?: string;
  /**
   * Freeze the interaction: the editor, the Run button and "Show solution" all
   * go inert. Cards set this once the outcome is settled, so a learner who
   * keeps typing cannot move a grade that has already been decided.
   */
  disabled?: boolean;
  /** Fired after every completed run. A reveal fires `onReveal`, never this. */
  onRun?: (summary: CodeRunSummary) => void;
  /** Fired once when the learner reveals the solution. */
  onReveal?: () => void;
  /**
   * Fired when a run produced no results at all — the code did not parse, no
   * function by that name was defined, or the worker hit `timeoutMs`. The same
   * message is shown to the learner; a card handles this to clear feedback of
   * its own that the failed run just made stale.
   */
  onFatal?: (message: string) => void;
  /** Rendered under the results — typically a Continue button. */
  children?: ReactNode;
}

/** What one case produced before it was graded, from either execution path. */
export interface RawResult {
  value: unknown;
  mutated: boolean;
  threw: string | null;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Runs the learner's function over one list of argument lists.
 *
 * **The single source of truth for case-execution semantics** — the
 * mutated-its-arguments check and the throw capture — and it runs on both
 * execution paths: `runCasesInline` calls it, and {@link WORKER_SRC} is built by
 * stringifying it, so the worker executes this exact code rather than a
 * hand-maintained copy of it.
 *
 * That is why it is written the way it is. It must have **no free variables**:
 * no imports, no module-scope constants, nothing the TypeScript compiler would
 * emit a helper for. `Function.prototype.toString` carries only the function's
 * own text into the worker, and by then the kit has been minified — a reference
 * to anything outside would arrive as an undefined identifier. Only true globals
 * (`JSON`, `String`) may be named here.
 *
 * Argument isolation is deliberately *not* done here: the worker gets it free
 * from the structured clone `postMessage` performs, and the inline path does it
 * in `runCasesInline`.
 */
export function executeCases(
  fn: (...args: unknown[]) => unknown,
  argSets: unknown[][],
): RawResult[] {
  const out: RawResult[] = [];
  for (let i = 0; i < argSets.length; i++) {
    const args = argSets[i] as unknown[];
    const before = JSON.stringify(args);
    try {
      const value = fn.apply(null, args);
      out.push({ value: value, mutated: JSON.stringify(args) !== before, threw: null });
    } catch (err) {
      out.push({ value: null, mutated: false, threw: String(err) });
    }
  }
  return out;
}

/**
 * The worker that actually runs learner code. Kept as a string so the card ships
 * as one file; it becomes a blob URL at run time, which is the only kind of
 * worker an opaque-origin iframe can construct.
 *
 * Only the plumbing is written here — compile the source, find the function,
 * post the results back. The grading semantics come from {@link executeCases},
 * stringified in, so they cannot drift from the inline path.
 */
export const WORKER_SRC = [
  `var __scExecuteCases = ${executeCases.toString()};`,
  "self.onmessage = function (e) {",
  "  var data = e.data || {};",
  "  var name = data.name;",
  "  var fn;",
  "  try {",
  "    fn = new Function(data.source + '\\n;return typeof ' + name + ' === \"function\" ? ' + name + ' : null;')();",
  "  } catch (err) {",
  "    self.postMessage({ fatal: 'Your code did not parse: ' + String(err) });",
  "    return;",
  "  }",
  "  if (typeof fn !== 'function') {",
  "    self.postMessage({ fatal: 'No function named ' + name + ' was defined.' });",
  "    return;",
  "  }",
  "  var out = __scExecuteCases(fn, data.args || []);",
  "  try {",
  "    self.postMessage({ results: out });",
  "  } catch (err) {",
  "    /* A non-cloneable return value (a function, a DOM node) would kill the",
  "       whole run; round-trip through JSON so the learner still sees results. */",
  "    self.postMessage({",
  "      results: out.map(function (r) {",
  "        var v = null;",
  "        try { v = JSON.parse(JSON.stringify(r.value)); } catch (e2) { v = String(r.value); }",
  "        return { value: v, mutated: r.mutated, threw: r.threw };",
  "      }),",
  "    });",
  "  }",
  "};",
].join("\n");

/**
 * One inline pass of the learner's function over `cases`.
 *
 * Every case is called with a **deep copy** of its arguments. Learner code is
 * free to mutate what it is handed, and a shallow copy would leave nested
 * arrays and objects shared with the card's own `cases` array: the first
 * mutating attempt would permanently rewrite inputs whose `expected` was
 * computed from the originals, and every later run would be graded against the
 * damage. The worker path gets this isolation for free — `postMessage`
 * structured-clones the cases on the way in.
 *
 * Module-level (and exported) so this can be tested without a DOM; the
 * component treats it as private.
 */
export function runCasesInline(
  fn: (...args: unknown[]) => unknown,
  cases: CodeCase[],
): RawResult[] {
  const argSets = cases.map((c) => {
    try {
      return structuredClone(c.args);
    } catch {
      /* Not structured-cloneable — a function, a DOM node. Nothing better is
         available here, and the worker path refuses such a case outright (which
         is exactly how it ends up on this path). */
      return c.args.slice();
    }
  });
  return executeCases(fn, argSets);
}

/**
 * The slice of `Worker` the runner touches. Narrow on purpose: it is the seam a
 * test double stands in on, and there is no DOM in `bun test`.
 */
export interface WorkerLike {
  postMessage(data: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { preventDefault?: () => void }) => void) | null;
}

export interface SpawnedWorker {
  worker: WorkerLike;
  /** Terminate the worker and release whatever it was built from. Idempotent. */
  release(): void;
}

/** How the runner gets a worker. Throwing means "this environment has none". */
export type SpawnWorker = () => SpawnedWorker;

/** Blob URL + `new Worker` — the only construction an opaque origin can do. */
function spawnBlobWorker(): SpawnedWorker {
  const url = URL.createObjectURL(
    new Blob([WORKER_SRC], { type: "text/javascript" }),
  );
  let worker: Worker;
  try {
    worker = new Worker(url);
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
  return {
    // A real Worker types its handlers against DOM events; the runner only ever
    // reads `.data` and calls `preventDefault`.
    worker: worker as unknown as WorkerLike,
    release() {
      try {
        worker.terminate();
      } catch {
        /* already gone */
      }
      URL.revokeObjectURL(url);
    },
  };
}

/** What the learner's code is to be run against, on either path. */
export interface RunRequest {
  source: string;
  functionName: string;
  cases: CodeCase[];
  /** Worker kill switch, in ms. Ignored by the inline path, which cannot be killed. */
  timeoutMs: number;
}

export type WorkerOutcome =
  | { kind: "results"; results: RawResult[] }
  /** The run produced nothing to grade, and the learner is told why. */
  | { kind: "fatal"; message: string }
  /** `timeoutMs` elapsed with work genuinely in flight. */
  | { kind: "timeout" }
  /** No usable worker here — the caller must fall back and stop trying. */
  | { kind: "unsupported"; reason: string };

/**
 * One worker run, with the settle-once state machine that makes the timeout
 * honest.
 *
 * Two rules hold the whole thing together:
 *
 *  1. **The timer is armed only after `postMessage` has succeeded.** Anything
 *     that can throw on the way in — spawning the worker, or a structured clone
 *     refusing a case argument (a function, a DOM node: `debounce(fn, ms)` is
 *     the everyday shape) — happens first and resolves `unsupported`. A run that
 *     never started can therefore never be reported as an infinite loop.
 *  2. **`settle` is the only way out**, and it is idempotent: it clears the
 *     timer, releases the worker and resolves exactly once, so a late message
 *     after a timeout (or a timeout after a message) is dropped.
 */
export function runInWorker(
  request: RunRequest,
  spawn: SpawnWorker = spawnBlobWorker,
): Promise<WorkerOutcome> {
  return new Promise<WorkerOutcome>((resolve) => {
    let spawned: SpawnedWorker;
    try {
      spawned = spawn();
    } catch (err) {
      resolve({ kind: "unsupported", reason: `no worker available: ${String(err)}` });
      return;
    }
    const { worker, release } = spawned;

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function settle(outcome: WorkerOutcome) {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      release();
      resolve(outcome);
    }

    worker.onmessage = (event) => {
      const data = (event?.data ?? {}) as {
        fatal?: string;
        results?: RawResult[];
      };
      if (data.fatal) settle({ kind: "fatal", message: data.fatal });
      else settle({ kind: "results", results: data.results ?? [] });
    };
    worker.onerror = (event) => {
      // Booted but could not load. Fall back rather than failing the attempt.
      event?.preventDefault?.();
      settle({ kind: "unsupported", reason: "the worker failed to load" });
    };

    try {
      worker.postMessage({
        source: request.source,
        name: request.functionName,
        args: request.cases.map((c) => c.args),
      });
    } catch (err) {
      // A DataCloneError here means the worker never received any work; the
      // inline path handles non-cloneable arguments and must get this run.
      settle({
        kind: "unsupported",
        reason: `arguments could not be sent to the worker: ${String(err)}`,
      });
      return;
    }

    timer = setTimeout(() => settle({ kind: "timeout" }), request.timeoutMs);
  });
}

export type RunOutcome =
  | { kind: "graded"; raw: RawResult[]; runner: "worker" | "inline" }
  | { kind: "fatal"; message: string };

/** No timeout on this path: an infinite loop hangs the frame, so it is the fallback only. */
function runInlineOutcome(request: RunRequest): RunOutcome {
  let fn: unknown;
  try {
    fn = new Function(
      `${request.source}\n;return typeof ${request.functionName} === "function" ? ${request.functionName} : null;`,
    )();
  } catch (err) {
    return { kind: "fatal", message: `Your code did not parse: ${String(err)}` };
  }
  if (typeof fn !== "function") {
    return {
      kind: "fatal",
      message: `No function named ${request.functionName} was defined.`,
    };
  }
  return {
    kind: "graded",
    raw: runCasesInline(fn as (...a: unknown[]) => unknown, request.cases),
    runner: "inline",
  };
}

/**
 * One complete run: the worker when it works, the inline sandbox when it does
 * not. `workerBroken` latches — some sandboxes refuse blob-URL workers, and a
 * case whose arguments cannot be cloned would refuse on every attempt — so a
 * fallback costs one wasted spawn per card, not one per run.
 */
export async function executeRun(
  request: RunRequest,
  options: {
    workerBroken?: { current: boolean };
    spawn?: SpawnWorker;
  } = {},
): Promise<RunOutcome> {
  const workerBroken = options.workerBroken ?? { current: false };

  if (!workerBroken.current) {
    const outcome = await runInWorker(request, options.spawn);
    switch (outcome.kind) {
      case "results":
        return { kind: "graded", raw: outcome.results, runner: "worker" };
      case "fatal":
        return { kind: "fatal", message: outcome.message };
      case "timeout":
        return {
          kind: "fatal",
          message: `Your code did not finish within ${request.timeoutMs / 1000}s — is there an infinite loop?`,
        };
      default:
        workerBroken.current = true;
    }
  }

  return runInlineOutcome(request);
}

/** Structural equality good enough for test expectations (JSON-shaped values). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    sameValue(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
    ),
  );
}

function show(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function caseLabel(fn: string, c: CodeCase): string {
  return c.label ?? `${fn}(${c.args.map(show).join(", ")})`;
}

/** A code editor plus a test runner — blob-URL worker with a timeout, falling back to `new Function()`. */
export function CodeRunner({
  functionName,
  starter,
  cases,
  check,
  timeoutMs = 2000,
  solution,
  runLabel = "Run tests",
  disabled = false,
  onRun,
  onReveal,
  onFatal,
  children,
}: CodeRunnerProps) {
  const [source, setSource] = useState(
    starter ?? `function ${functionName}() {\n  // your code here\n}\n`,
  );
  const [busy, setBusy] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [summary, setSummary] = useState<CodeRunSummary | null>(null);
  const [revealed, setRevealed] = useState(false);

  /* Latched by `executeRun` the first time no worker could be used — a sandbox
     that refuses blob-URL workers, or a case argument structured clone will not
     carry. Every later run then goes straight to the inline path (no timeout). */
  const workerBroken = useRef(false);

  if (!IDENTIFIER.test(functionName)) {
    throw new Error(
      `CodeRunner: functionName ${JSON.stringify(functionName)} is not a JavaScript identifier.`,
    );
  }

  function grade(raw: RawResult[], runner: "worker" | "inline", src: string) {
    const results: CodeCaseOutcome[] = cases.map((c, index) => {
      const r = raw[index];
      const label = caseLabel(functionName, c);
      if (!r) return { index, label, ok: false, detail: "no result", value: undefined, threw: null, mutated: false };
      if (r.threw) {
        return { index, label, ok: false, detail: `threw ${r.threw}`, value: undefined, threw: r.threw, mutated: false };
      }
      if (c.noMutate && r.mutated) {
        return { index, label, ok: false, detail: "modified its arguments", value: r.value, threw: null, mutated: true };
      }
      const verdict = check
        ? check(r.value, c, index)
        : sameValue(r.value, c.expected);
      if (verdict === true) {
        return { index, label, ok: true, detail: `→ ${show(r.value)}`, value: r.value, threw: null, mutated: r.mutated };
      }
      const detail =
        typeof verdict === "string"
          ? verdict
          : `got ${show(r.value)}, expected ${show(c.expected)}`;
      return { index, label, ok: false, detail, value: r.value, threw: null, mutated: r.mutated };
    });

    const passed = results.filter((r) => r.ok).length;
    const next: CodeRunSummary = {
      passed,
      total: cases.length,
      allPassed: passed === cases.length && cases.length > 0,
      runner,
      results,
      source: src,
    };
    setBusy(false);
    setFatal(null);
    setSummary(next);
    onRun?.(next);
  }

  /** A run that produced nothing to grade. The card hears about it too. */
  function fail(message: string) {
    setBusy(false);
    setFatal(message);
    onFatal?.(message);
  }

  async function run() {
    if (busy || disabled) return;
    const src = source;
    setBusy(true);
    setFatal(null);
    setSummary(null);

    const outcome = await executeRun(
      { source: src, functionName, cases, timeoutMs },
      { workerBroken },
    );
    if (outcome.kind === "fatal") fail(outcome.message);
    else grade(outcome.raw, outcome.runner, src);
  }

  function reveal() {
    if (revealed || disabled || solution === undefined) return;
    setRevealed(true);
    setSource(solution);
    setSummary(null);
    setFatal(null);
    onReveal?.();
  }

  return (
    <div className="sc-stack">
      <textarea
        className="sc-editor"
        spellCheck={false}
        value={source}
        disabled={disabled}
        aria-label="Your solution"
        onChange={(e) => setSource(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void run();
          }
        }}
      />

      <div className="sc-actions">
        <Button
          variant="primary"
          disabled={busy || disabled}
          onClick={() => void run()}
        >
          {busy ? "Running…" : runLabel}
        </Button>
        {solution !== undefined && !revealed && (
          <Button disabled={disabled} onClick={reveal}>
            Show solution
          </Button>
        )}
        <p className="sc-hint">Ctrl/⌘ + Enter runs the tests.</p>
      </div>

      {fatal && (
        <div className="sc-feedback sc-feedback--wrong" role="status">
          <p className="sc-feedback__body">{fatal}</p>
        </div>
      )}

      {revealed && (
        <div className="sc-feedback sc-feedback--wrong" role="status">
          <p className="sc-feedback__body">
            One way to do it — read it through, then continue. This counts as a miss.
          </p>
        </div>
      )}

      {summary && (
        <div className="sc-panel sc-cases">
          <h2 className="sc-cases__title">
            {summary.passed} / {summary.total} passing ·{" "}
            {summary.runner === "worker" ? "web worker" : "inline sandbox"}
          </h2>
          {summary.results.map((r) => (
            <div
              key={r.index}
              className={r.ok ? "sc-case sc-case--pass" : "sc-case sc-case--fail"}
            >
              <span className="sc-case__mark" aria-hidden="true">
                {r.ok ? "✓" : "✗"}
              </span>
              <span>{r.label}</span>
              <span className="sc-case__detail">{r.detail}</span>
            </div>
          ))}
        </div>
      )}

      {children}
    </div>
  );
}
