import { useState } from "react";
import type { ReactNode } from "react";
import type { Grade } from "../../shared/types";
import type { GradeResult } from "../hooks/useGrade";
import { useGrade } from "../hooks/useGrade";
import { Button } from "./Button";
import { Feedback } from "./Feedback";
import { SelfGrade } from "./SelfGrade";

export interface FreeResponseOutcome extends GradeResult {
  answer: string;
  /** How many answers the learner submitted, this one included. Always ≥ 1. */
  attempts: number;
  /**
   * The learner disagreed with the grader and picked a different grade. Only
   * possible with `showGradeOverride`, and only when a verdict came back.
   */
  overridden: boolean;
}

export interface FreeResponseProps {
  placeholder?: string;
  submitLabel?: string;
  continueLabel?: string;
  /** Minimum characters before Submit enables. Default 1. */
  minLength?: number;
  rows?: number;
  /**
   * Add "Try again" beside Continue: the learner goes back to the editor with
   * their answer still in it and can be re-graded. Default `false`, because a
   * card that grades on the first answer is the honest default — offer this
   * where a second pass is the point (writing, explaining, debugging prose).
   */
  allowRetry?: boolean;
  /**
   * Show the four scheduler grades under the verdict, with the one the verdict
   * implies preselected, so the learner can disagree with the grader. `onDone`
   * then reports their pick as `grade` and sets `overridden`. Default `false`.
   */
  showGradeOverride?: boolean;
  /** Extra context shown above the textarea. */
  children?: ReactNode;
  /**
   * Fired with `true` when the learner submits, and with `false` if "Try again"
   * puts them back in the editor. This is how a *sibling* of this component
   * follows the same phase — e.g. an "I don't know" button next to the card's
   * `<FreeResponse>` that must disappear once an answer is in.
   */
  onSubmittedChange?: (submitted: boolean) => void;
  /**
   * Fired when the learner presses Continue after seeing the verdict. Typically
   * `({ grade, answer }) => complete({ grade, detail: answer })`.
   */
  onDone: (outcome: FreeResponseOutcome) => void;
}

const TONE = { right: "right", close: "close", wrong: "wrong" } as const;

/** A graded answer box: textarea → `card:grade` → verdict, feedback, and an explicit Continue. */
export function FreeResponse({
  placeholder = "Write your answer…",
  submitLabel = "Submit",
  continueLabel = "Continue",
  minLength = 1,
  rows,
  allowRetry = false,
  showGradeOverride = false,
  children,
  onSubmittedChange,
  onDone,
}: FreeResponseProps) {
  const grade = useGrade();
  const [answer, setAnswer] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [attempts, setAttempts] = useState(0);
  /** The learner's explicit pick, or null while the suggestion stands. */
  const [picked, setPicked] = useState<Grade | null>(null);

  const canSubmit =
    !grade.grading && !submitted && answer.trim().length >= minLength;

  async function submit() {
    if (!canSubmit) return;
    setSubmitted(true);
    setAttempts(attempts + 1);
    setPicked(null);
    onSubmittedChange?.(true);
    if (!grade.available) {
      // No rubric means the host will reject `card:grade`. Say so rather than
      // letting the learner press a button that can only fail.
      return;
    }
    await grade.submit(answer.trim());
  }

  /** Back to the editor, answer intact, last verdict thrown away. */
  function retry() {
    if (grade.grading) return;
    grade.reset();
    setSubmitted(false);
    setPicked(null);
    onSubmittedChange?.(false);
  }

  const showResult = submitted && !grade.grading;
  /* What the verdict implies (SPEC §3.5), or null when nothing was graded. */
  const suggested = grade.grade;
  /* `hard` is the honest middle when the learner is grading an ungraded answer. */
  const chosen = showGradeOverride ? (picked ?? suggested ?? "hard") : suggested;
  const overridden = suggested !== null && picked !== null && picked !== suggested;

  return (
    <div className="sc-stack">
      {children}

      <textarea
        className="sc-editor"
        style={rows ? undefined : { minHeight: 140 }}
        rows={rows}
        value={answer}
        placeholder={placeholder}
        disabled={submitted}
        autoFocus
        aria-label="Your answer"
        onChange={(e) => setAnswer(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
      />

      {!submitted && (
        <div className="sc-actions">
          <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>
            {submitLabel}
          </Button>
          <p className="sc-hint">Ctrl/⌘ + Enter submits.</p>
        </div>
      )}

      {grade.grading && <p className="sc-hint">Grading…</p>}

      {showResult && !grade.available && (
        <Feedback tone="neutral" title="Not graded">
          This card has no grading rubric, so your answer was not sent anywhere.
          Read it back against what you expected, then continue.
        </Feedback>
      )}

      {showResult && grade.available && grade.error && (
        <Feedback tone="neutral" title="Grading failed">
          {grade.error}
        </Feedback>
      )}

      {showResult && grade.verdict && (
        <Feedback tone={TONE[grade.verdict]}>{grade.feedback}</Feedback>
      )}

      {showResult && showGradeOverride && (
        <div className="sc-stack">
          <p className="sc-hint">
            {suggested
              ? "Suggested grade — change it if you disagree with the grader."
              : "Nothing was graded — pick the grade that matches how it went."}
          </p>
          <SelfGrade selected={chosen} onGrade={setPicked} />
        </div>
      )}

      {showResult && (
        <div className="sc-actions">
          <Button
            variant="primary"
            autoFocus
            onClick={() =>
              onDone({
                verdict: grade.verdict,
                feedback: grade.feedback,
                error: grade.error,
                grade: chosen,
                answer: answer.trim(),
                attempts,
                overridden,
              })
            }
          >
            {continueLabel}
          </Button>
          {allowRetry && <Button onClick={retry}>Try again</Button>}
        </div>
      )}
    </div>
  );
}
