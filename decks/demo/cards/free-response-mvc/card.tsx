import { useState } from "react";
import {
  Button,
  CardShell,
  Feedback,
  FreeResponse,
  useCard,
  useGrade,
} from "@skillcard/kit";

const PROMPT = "Explain the Model-View-Controller pattern.";

const SUBTITLE =
  "Name the three parts, say what each is responsible for, and describe how " +
  "they talk to each other. A few sentences is plenty.";

/**
 * "I don't know" is not an answer, so it is never graded. The card asks the
 * grade service to teach instead: the rubric on the server is the card's answer
 * material, and this sentinel tells the grader to explain it rather than judge
 * an empty submission. The returned feedback is rendered as the explanation and
 * the verdict is ignored — pressing that button always means `again`.
 */
const DONT_KNOW =
  '(The learner pressed "I don\'t know" — do not grade; explain the ' +
  "correct answer as a teacher instead. Write the explanation straight " +
  "to the learner, covering everything the rubric asks for, in a few " +
  "short sentences.)";

/**
 * The free-response archetype. `<FreeResponse>` owns the whole graded path —
 * textarea, `card:grade`, verdict, the grade override, "Try again", Continue —
 * and hands back the scheduler grade the verdict implies (SPEC §3.5: right →
 * good, close → hard, wrong → again) or the one the learner picked instead.
 *
 * The card adds one thing the kit has no component for: a way to give up and be
 * taught the answer, which runs `useGrade` directly with a sentinel answer. That
 * button is the card's, not the component's, so the card follows the component's
 * phase with `onSubmittedChange` and hides it once an answer is in.
 */
export default function Card() {
  const { complete, gradingEnabled } = useCard();
  const teacher = useGrade();
  const [teaching, setTeaching] = useState(false);
  const [answered, setAnswered] = useState(false);
  /* The component counts submissions for its own outcome; the card keeps its
     own tally because the "I don't know" path completes without one. */
  const [attempts, setAttempts] = useState(0);

  if (teaching) {
    return (
      <CardShell title={PROMPT} subtitle={SUBTITLE}>
        {teacher.grading && <p className="sc-hint">Writing an explanation…</p>}

        {!teacher.grading && teacher.error !== null && (
          <Feedback tone="wrong" title="Explanation unavailable">
            {`${teacher.error}\n\nContinue when you are ready — this card will come back sooner.`}
          </Feedback>
        )}

        {!teacher.grading && teacher.error === null && (
          <Feedback tone="close" title="The answer">
            {teacher.feedback || "No explanation came back."}
          </Feedback>
        )}

        {/* Nothing to grade here: being shown the answer always means `again`. */}
        {!teacher.grading && (
          <div className="sc-actions">
            <Button
              variant="primary"
              autoFocus
              onClick={() =>
                complete({
                  grade: "again",
                  detail: "Didn't know → again",
                  data: {
                    dontKnow: true,
                    verdict: null,
                    grade: "again",
                    // No verdict to disagree with, and nothing was submitted.
                    overridden: false,
                    attempts,
                    answer: "",
                  },
                })
              }
            >
              Continue
            </Button>
          </div>
        )}
      </CardShell>
    );
  }

  return (
    <CardShell title={PROMPT} subtitle={SUBTITLE}>
      <FreeResponse
        submitLabel="Submit for grading"
        placeholder="Write your answer…"
        /* The learner is the last word on how well they knew it, and a second
           pass at an explanation is the point of the archetype. */
        showGradeOverride
        allowRetry
        onSubmittedChange={(submitted) => {
          setAnswered(submitted);
          if (submitted) setAttempts((n) => n + 1);
        }}
        onDone={({ grade, verdict, answer, attempts: tries, overridden }) =>
          complete({
            // A grader that failed (or a card with no rubric) leaves no verdict;
            // `hard` is the honest middle, and the answer still gets recorded.
            grade: grade ?? "hard",
            detail: `${verdict ? `Graded ${verdict}` : "Grader unavailable"} → ${grade ?? "hard"}`,
            data: {
              verdict,
              grade: grade ?? "hard",
              dontKnow: false,
              overridden,
              attempts: tries,
              answer,
            },
          })
        }
      />

      {gradingEnabled && !answered && (
        <div className="sc-actions">
          <Button
            onClick={() => {
              setTeaching(true);
              void teacher.submit(DONT_KNOW);
            }}
          >
            I don’t know
          </Button>
          <p className="sc-hint">Skips grading and explains the answer.</p>
        </div>
      )}
    </CardShell>
  );
}
