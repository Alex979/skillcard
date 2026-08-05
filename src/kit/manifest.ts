/**
 * The model-facing catalogue of `@skillcard/kit`.
 *
 * This is what the card generator is told exists. It is **hand-maintained on
 * purpose**: the prompt needs a signature and one useful line per export, and
 * the summaries here are the same one-liners that sit above each export in
 * `src/kit/`. Keeping it as data (rather than prose in the prompt file) is what
 * lets a later phase replace the hand-maintained list with harvested JSDoc
 * without touching the prompt template or the renderer.
 *
 * Each entry also carries the {@link KitEntry.file} it is defined in, which is
 * what the generator's `view_component` tool resolves a name against: the
 * catalogue is one line per export, and the tool serves the whole file behind
 * it when the model needs the real props rather than the summary.
 *
 * Adding an export to `src/kit/index.ts` without adding it here means the model
 * never learns it exists — `src/server/generate.test.ts` guards against that
 * drift in both directions, and against a `file` that no longer exists.
 */

export type KitEntryKind = "hook" | "component" | "util";

export interface KitEntry {
  /** Exactly the exported name, as imported from `@skillcard/kit`. */
  name: string;
  kind: KitEntryKind;
  /**
   * Where the export is defined, relative to `src/kit/`. This is the file
   * `view_component` returns; several utils legitimately share one.
   */
  file: string;
  /** How a card author writes it, props included. */
  signature: string;
  /** One line: what it is for. Mirrors the JSDoc summary on the export. */
  summary: string;
  /** Anything a model would otherwise get wrong. One line each. */
  notes?: string[];
}

export const KIT_MANIFEST: KitEntry[] = [
  /* ---------------------------------------------------------------- */
  /* Hooks                                                             */
  /* ---------------------------------------------------------------- */
  {
    name: "useCard",
    kind: "hook",
    file: "context.tsx",
    signature:
      "useCard(): { meta, seed, sessionId, theme, rand, complete, progress, error, llmEnabled, gradingEnabled }",
    summary:
      "The card's handle on the host: `meta`, `seed`, a seeded `rand()`, and `complete` / `progress` / `error`.",
    notes: [
      "`complete(outcome?: { grade?, detail?, data? })` ends the card. Every card must reach it. Calling it twice is a no-op.",
      "`grade` is `\"again\" | \"hard\" | \"good\" | \"easy\"` and is required for `srs` cards.",
      "`rand(): number` is mulberry32 seeded from the host seed — the only legal source of randomness in a card.",
      "`meta` is the card's `meta.json`; `seed` and `sessionId` come from `host:init` and are available on the first render.",
      "`progress(note)` is optional telemetry; `error(message)` reports an unrecoverable failure to the host.",
      "`llmEnabled` / `gradingEnabled` say whether `meta` granted those services — never offer one the card was not granted.",
    ],
  },
  {
    name: "useLlm",
    kind: "hook",
    file: "hooks/useLlm.ts",
    signature:
      "useLlm(): { text, streaming, error, enabled, send(request), cancel(), reset() }",
    summary:
      "The streaming LLM service: sends `card:llm` and folds the streamed reply back into React state.",
    notes: [
      "`send({ messages, system?, maxTokens? })` resolves with `{ text, error, cancelled }` and never rejects.",
      "`text` grows as the reply streams; `streaming` is true until the turn ends. Render both with `<LlmStream state={llm} />`.",
      "Starting a second turn abandons the first. Request ids, aborts and stale chunks are handled for you.",
      "`enabled` mirrors `meta.llm.enabled`; when false the host rejects the call, so hide the affordance instead.",
    ],
  },
  {
    name: "useGrade",
    kind: "hook",
    file: "hooks/useGrade.ts",
    signature:
      "useGrade(): { verdict, feedback, error, grade, grading, available, submit(answer), reset() }",
    summary:
      "The AI grading service: sends `card:grade` and resolves with the verdict, its feedback, and the scheduler grade it implies.",
    notes: [
      "`submit(answer)` resolves with `{ verdict, feedback, error, grade }` and never rejects.",
      "`verdict` is `\"right\" | \"close\" | \"wrong\"`; `grade` is the matching `good` / `hard` / `again` — hand it straight to `complete()`.",
      "`available` mirrors `meta.grading.rubric`. Prefer `<FreeResponse>`, which wires this hook up for you.",
    ],
  },

  /* ---------------------------------------------------------------- */
  /* Components                                                        */
  /* ---------------------------------------------------------------- */
  {
    name: "CardShell",
    kind: "component",
    file: "components/CardShell.tsx",
    signature:
      "<CardShell title eyebrow? subtitle? wide?>{children}</CardShell>",
    summary:
      "The centred, themed page frame every card lives in — eyebrow, title, subtitle, then content.",
    notes: [
      "Use it as the outermost element of the card. `eyebrow` defaults to `meta.topic`.",
      "`wide` widens the column from 680px to 880px, for editor- or canvas-style cards.",
    ],
  },
  {
    name: "Button",
    kind: "component",
    file: "components/Button.tsx",
    signature:
      '<Button variant?="default|primary|ghost" small? onClick disabled? autoFocus?>{children}</Button>',
    summary:
      "The themed button every card action uses; `variant=\"primary\"` marks the one obvious next step.",
    notes: [
      "Accepts every native `<button>` prop except `className`. Put rows of them in a `<div className=\"sc-actions\">`.",
    ],
  },
  {
    name: "ChoiceGroup",
    kind: "component",
    file: "components/ChoiceGroup.tsx",
    signature:
      "<ChoiceGroup choices={[{ id, label, correct? }]} value onPick={(id, choice) => …} revealed? disabled? digitKeys? />",
    summary:
      "A single-select list of answers, keyboard-navigable with digit shortcuts and colour-coded on reveal.",
    notes: [
      "`id` is stable identity, not position — shuffle the array with `shuffle(rand, choices)` and the marking still works.",
      "`revealed` freezes the list and colours the correct answer (and the learner's wrong pick).",
      "Digits 1–9 pick a choice unless `digitKeys={false}`.",
    ],
  },
  {
    name: "Feedback",
    kind: "component",
    file: "components/Feedback.tsx",
    signature:
      '<Feedback tone="right|close|wrong|neutral" title?>{why}</Feedback>',
    summary:
      "The verdict banner after an answer — tone-coloured, and required to say *why*.",
    notes: [
      "`title` defaults to a headline for the tone (Correct / Close / Not quite); pass `null` for none.",
    ],
  },
  {
    name: "RevealPanel",
    kind: "component",
    file: "components/RevealPanel.tsx",
    signature:
      '<RevealPanel label?="Show answer" revealed? onReveal? hotkeys?>{answer}</RevealPanel>',
    summary:
      "The hidden half of a flip card: a button, then the answer, with Enter/Space bound to reveal.",
    notes: [
      "Uncontrolled by default. Pass `revealed` *and* `onReveal` when the card needs to know it happened.",
    ],
  },
  {
    name: "SelfGrade",
    kind: "component",
    file: "components/SelfGrade.tsx",
    signature:
      "<SelfGrade onGrade={(grade) => …} selected? disabled? digitKeys? />",
    summary:
      "The four self-grade buttons (again / hard / good / easy) with 1–4 bound as shortcuts.",
    notes: [
      "The learner's click is the completing interaction: `onGrade={(grade) => complete({ grade, detail })}`.",
      "Pass `selected` to make it a chooser instead — that button is marked pressed and `onGrade` only records the pick.",
    ],
  },
  {
    name: "CodeRunner",
    kind: "component",
    file: "components/CodeRunner.tsx",
    signature:
      "<CodeRunner functionName starter? cases={[{ label?, args, expected?, noMutate? }]} check? timeoutMs? solution? runLabel? disabled? onRun onReveal? onFatal?>{continueButton}</CodeRunner>",
    summary:
      "A code editor plus a test runner — blob-URL worker with a timeout, falling back to `new Function()`.",
    notes: [
      "`onRun(summary)` gives `{ passed, total, allPassed, results, runner, source }` after every completed run.",
      "`check(value, testCase, index)` returns `true` or a string explaining the failure; omit it to compare against `expected`.",
      "Passing `solution` adds a \"Show solution\" button; `onReveal` fires once when the learner uses it (grade it as a miss). A reveal does not fire `onRun`.",
      "`onFatal(message)` fires when a run produced no results — a parse error, a missing function, or a timeout; use it to clear feedback of your own that just went stale.",
      "`disabled` freezes the editor, Run and \"Show solution\"; set it once the card's outcome is settled.",
      "Each case is run against a deep copy of its `args`, so a mutating solution cannot corrupt later runs.",
      "`children` renders under the results — that is where the Continue button goes.",
    ],
  },
  {
    name: "FreeResponse",
    kind: "component",
    file: "components/FreeResponse.tsx",
    signature:
      "<FreeResponse onDone={({ grade, verdict, feedback, answer, attempts, overridden }) => …} placeholder? submitLabel? continueLabel? minLength? rows? allowRetry? showGradeOverride? onSubmittedChange?>{context}</FreeResponse>",
    summary:
      "A graded answer box: textarea → `card:grade` → verdict, feedback, and an explicit Continue.",
    notes: [
      "Owns the whole free-response flow, `useGrade` included. `onDone` fires on Continue, not on submit.",
      "Degrades honestly when the card has no rubric: it says the answer was not graded rather than failing.",
      "`showGradeOverride` shows the four scheduler grades with the verdict's grade preselected; `onDone` then reports the learner's pick as `grade` and sets `overridden`.",
      "`allowRetry` adds \"Try again\" beside Continue: back to the editor, answer intact, `attempts` counting submissions.",
      "`onSubmittedChange(submitted)` reports the phase, for a sibling affordance of your own that must disappear once an answer is in.",
    ],
  },
  {
    name: "LlmStream",
    kind: "component",
    file: "components/LlmStream.tsx",
    signature: '<LlmStream state={llm} title?="AI" placeholder? />',
    summary:
      "The AI output pane: streamed text with a live cursor, and the error state when the service fails.",
    notes: ["`state` is the object `useLlm()` returned."],
  },

  /* ---------------------------------------------------------------- */
  /* Seeded randomness                                                 */
  /* ---------------------------------------------------------------- */
  {
    name: "shuffle",
    kind: "util",
    file: "rand.ts",
    signature: "shuffle(rand, items): T[]",
    summary: "A copy of `items` shuffled with `rand` (Fisher–Yates); the input is untouched.",
  },
  {
    name: "pick",
    kind: "util",
    file: "rand.ts",
    signature: "pick(rand, items): T",
    summary: "One element of `items`, drawn from `rand`.",
  },
  {
    name: "randInt",
    kind: "util",
    file: "rand.ts",
    signature: "randInt(rand, min, max): number",
    summary: "Integer in `[min, max]`, drawn from `rand`.",
  },
  {
    name: "mulberry32",
    kind: "util",
    file: "rand.ts",
    signature: "mulberry32(seed): () => number",
    summary:
      "The PRNG behind `useCard().rand` — only needed for a second independent stream.",
  },
];

/** Every name the manifest documents, for the drift guard in `kit.test.tsx`. */
export const KIT_MANIFEST_NAMES: string[] = KIT_MANIFEST.map((e) => e.name);
