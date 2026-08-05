import { useEffect } from "react";
import type { Grade } from "../../shared/types";
import { GRADES } from "../../shared/types";

const HINTS: Record<Grade, string> = {
  again: "Blank — show it soon",
  hard: "Got there slowly",
  good: "Recalled it",
  easy: "Instant",
};

export interface SelfGradeProps {
  onGrade: (grade: Grade) => void;
  disabled?: boolean;
  /** Bind 1–4 to again / hard / good / easy. Default `true`. */
  digitKeys?: boolean;
  /**
   * Turns the row into a chooser rather than four one-shot actions: the
   * matching button is marked pressed, and `onGrade` records a pick that
   * something else (a Continue button) acts on later. Omit it for the usual
   * "click a grade and the card completes" flow.
   */
  selected?: Grade | null;
}

/** The four self-grade buttons (again / hard / good / easy) with 1–4 bound as shortcuts. */
export function SelfGrade({
  onGrade,
  disabled = false,
  digitKeys = true,
  selected,
}: SelfGradeProps) {
  useEffect(() => {
    if (!digitKeys || disabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      const index = "1234".indexOf(event.key);
      if (index === -1) return;
      event.preventDefault();
      onGrade(GRADES[index] as Grade);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [digitKeys, disabled, onGrade]);

  return (
    <div className="sc-grade" role="group" aria-label="How well did you know it?">
      {GRADES.map((grade, index) => (
        <button
          key={grade}
          type="button"
          className={`sc-btn sc-grade__btn sc-grade__btn--${grade}`}
          disabled={disabled}
          /* Undefined unless the row is a chooser: a plain action button that
             claims a pressed state reads as a toggle to a screen reader. */
          aria-pressed={selected === undefined ? undefined : selected === grade}
          onClick={() => onGrade(grade)}
        >
          <span className="sc-grade__name">
            {index + 1} · {grade}
          </span>
          <span className="sc-grade__hint">{HINTS[grade]}</span>
        </button>
      ))}
    </div>
  );
}
