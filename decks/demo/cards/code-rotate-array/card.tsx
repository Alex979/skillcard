import { useState } from "react";
import {
  Button,
  CardShell,
  CodeRunner,
  Feedback,
  randInt,
  useCard,
} from "@skillcard/kit";
import type { CodeCase, CodeRunSummary } from "@skillcard/kit";

const STARTER = `function rotate(nums, k) {
  // your code here
}
`;

const SOLUTION = `function rotate(nums, k) {
  const n = nums.length;
  if (n === 0) return [];
  const shift = k % n;
  return nums.slice(n - shift).concat(nums.slice(0, n - shift));
}`;

/**
 * The expected answers are computed here, on the card's side of the bridge. The
 * runner only ever ships `args` into the worker, so the learner's code cannot
 * read this function or the values it produced.
 */
function reference(nums: number[], k: number): number[] {
  const n = nums.length;
  const out = new Array<number>(n);
  if (n === 0) return out;
  for (let i = 0; i < n; i++) out[(i + (k % n)) % n] = nums[i];
  return out;
}

/**
 * `meta.randomized` is true: the seed picks the inputs, so repetition trains the
 * skill instead of a memorized answer. The edge cases are fixed even though the
 * numbers are not — `k = 0`, `k > nums.length` and the empty array are the three
 * things a rotate implementation usually gets wrong.
 */
function buildCases(rand: () => number): CodeCase[] {
  const numbers = (n: number) =>
    Array.from({ length: n }, () => randInt(rand, 10, 99));

  const a = numbers(randInt(rand, 5, 7));
  const b = numbers(randInt(rand, 4, 7));
  const c = numbers(6);

  const inputs: { nums: number[]; k: number }[] = [
    { nums: a, k: randInt(rand, 1, a.length - 1) },
    { nums: b, k: 0 },
    { nums: c, k: randInt(rand, c.length + 1, c.length * 2) },
    { nums: [], k: 3 },
  ];

  return inputs.map(({ nums, k }) => ({
    args: [nums, k],
    expected: reference(nums, k),
    noMutate: true,
  }));
}

/**
 * The code-challenge archetype: `<CodeRunner>` owns the editor, the sandboxed
 * run and the per-case results, and the card owns the story around them — how
 * many attempts it took, whether the solution was revealed, and what that adds
 * up to as a grade.
 *
 * Internally verified (SPEC §3.5): a clean first-try pass is `easy`, any later
 * pass is `good`, giving up is `again`.
 */
export default function Card() {
  const { complete, progress, rand } = useCard();
  const [cases] = useState(() => buildCases(rand));
  const [summary, setSummary] = useState<CodeRunSummary | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [passed, setPassed] = useState(false);
  const [revealed, setRevealed] = useState(false);

  /* Passing (or giving up) settles the outcome; further runs must not move it. */
  const settled = passed || revealed;

  function onRun(run: CodeRunSummary) {
    if (settled) return;
    setSummary(run);
    setAttempts(attempts + 1);
    setPassed(run.allPassed);
    progress(`ran tests, ${run.passed}/${run.total} passing`);
  }

  function finish() {
    complete({
      grade: !passed ? "again" : attempts === 1 && !revealed ? "easy" : "good",
      detail: passed
        ? `Passed ${cases.length}/${cases.length} tests in ${attempts} attempt(s)`
        : `Revealed the solution after ${attempts} attempt(s)`,
      data: {
        passed,
        attempts,
        revealed,
        runner: summary?.runner ?? "worker",
      },
    });
  }

  return (
    <CardShell
      wide
      title="Rotate an array to the right"
      subtitle={
        <>
          Implement <code>rotate(nums, k)</code>. It returns a <b>new</b> array
          whose elements are those of <code>nums</code> shifted <code>k</code>{" "}
          positions to the right, wrapping around. <code>k</code> is a
          non-negative integer and may be larger than <code>nums.length</code>.{" "}
          <code>nums</code> must not be modified.
        </>
      }
    >
      <CodeRunner
        functionName="rotate"
        starter={STARTER}
        solution={SOLUTION}
        cases={cases}
        /* The outcome is decided; freeze the editor so it cannot be argued
           with after the fact. */
        disabled={settled}
        onRun={onRun}
        onReveal={() => {
          if (!passed) setRevealed(true);
        }}
        /* A parse error or a timeout leaves no results, so the banner from the
           previous run has to go with them — otherwise "Not there yet" sits
           under an error about code that never ran. */
        onFatal={() => {
          if (!settled) setSummary(null);
        }}
      >
        {summary && !revealed && (
          <Feedback tone={summary.allPassed ? "right" : "wrong"} title={null}>
            {!summary.allPassed
              ? "Not there yet — fix the failures above and run again."
              : attempts === 1
                ? "All tests pass, first try."
                : `All tests pass after ${attempts} attempts.`}
          </Feedback>
        )}

        {/* Pacing (SPEC §3.2): the results are worth reading, so the card waits
            for an explicit Continue rather than completing on the last run. */}
        {settled && (
          <div className="sc-actions">
            <Button variant="primary" autoFocus onClick={finish}>
              Continue
            </Button>
          </div>
        )}
      </CodeRunner>
    </CardShell>
  );
}
