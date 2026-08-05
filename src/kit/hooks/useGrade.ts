import { useCallback, useEffect, useRef, useState } from "react";
import type { Grade, Verdict } from "../../shared/types";
import { VERDICT_GRADE } from "../../shared/types";
import { nextRequestId, onHostMessage, sendToHost } from "../bridge";
import { useCard } from "../context";

/** How one grading round ended. `submit()` resolves with this and never rejects. */
export interface GradeResult {
  verdict: Verdict | null;
  feedback: string;
  error: string | null;
  /** The scheduler grade implied by `verdict` (SPEC §3.5), or `null` on failure. */
  grade: Grade | null;
}

export interface UseGrade {
  verdict: Verdict | null;
  feedback: string;
  error: string | null;
  /** Scheduler grade for the last verdict — hand this straight to `complete()`. */
  grade: Grade | null;
  /** True between `card:grade` and `host:grade:result` / `:error`. */
  grading: boolean;
  /**
   * `meta.grading.rubric` is set. False means the host will reject
   * `card:grade`, so the card must grade itself some other way.
   */
  available: boolean;
  submit: (answer: string) => Promise<GradeResult>;
  reset: () => void;
}

const EMPTY: GradeResult = {
  verdict: null,
  feedback: "",
  error: null,
  grade: null,
};

/**
 * The AI grading service (SPEC §3.6): sends `card:grade` with the learner's
 * answer and resolves with the host's verdict, feedback, and the scheduler
 * grade that verdict maps to.
 */
export function useGrade(): UseGrade {
  const { gradingEnabled } = useCard();
  const [state, setState] = useState<GradeResult>(EMPTY);
  const [grading, setGrading] = useState(false);

  const pending = useRef<{
    id: string;
    settle: (result: GradeResult) => void;
  } | null>(null);

  const abandon = useCallback(() => {
    const round = pending.current;
    if (!round) return;
    pending.current = null;
    round.settle(EMPTY);
  }, []);

  useEffect(() => {
    const off = onHostMessage((type, payload) => {
      const round = pending.current;
      if (!round || payload.requestId !== round.id) return;

      if (type === "host:grade:result") {
        const verdict =
          payload.verdict === "right" ||
          payload.verdict === "close" ||
          payload.verdict === "wrong"
            ? payload.verdict
            : null;
        const result: GradeResult = {
          verdict,
          feedback: typeof payload.feedback === "string" ? payload.feedback : "",
          error: verdict ? null : "The grader returned an unusable verdict.",
          grade: verdict ? VERDICT_GRADE[verdict] : null,
        };
        pending.current = null;
        setGrading(false);
        setState(result);
        round.settle(result);
      } else if (type === "host:grade:error") {
        const result: GradeResult = {
          ...EMPTY,
          error:
            typeof payload.message === "string" && payload.message.length > 0
              ? payload.message
              : "The grade request failed.",
        };
        pending.current = null;
        setGrading(false);
        setState(result);
        round.settle(result);
      }
    });
    return () => {
      off();
      abandon();
    };
  }, [abandon]);

  const submit = useCallback(
    (answer: string): Promise<GradeResult> => {
      abandon();
      setState(EMPTY);
      setGrading(true);

      const id = nextRequestId("grade");
      return new Promise<GradeResult>((resolve) => {
        pending.current = { id, settle: resolve };
        sendToHost("card:grade", { requestId: id, answer });
      });
    },
    [abandon],
  );

  const reset = useCallback(() => {
    abandon();
    setGrading(false);
    setState(EMPTY);
  }, [abandon]);

  return {
    verdict: state.verdict,
    feedback: state.feedback,
    error: state.error,
    grade: state.grade,
    grading,
    available: gradingEnabled,
    submit,
    reset,
  };
}
