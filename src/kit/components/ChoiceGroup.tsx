import { useEffect } from "react";
import type { ReactNode } from "react";

export interface Choice {
  /** Stable identity — not the position, so options can be shuffled by seed. */
  id: string;
  label: ReactNode;
  /** Marked correct once `revealed` is true. */
  correct?: boolean;
}

export interface ChoiceGroupProps {
  choices: Choice[];
  /** The picked choice id, or `null` before an answer. */
  value?: string | null;
  onPick: (id: string, choice: Choice) => void;
  /** Freeze the list and colour the correct / incorrect answers. */
  revealed?: boolean;
  disabled?: boolean;
  /** Bind digits 1–9 to the first nine choices. Default `true`. */
  digitKeys?: boolean;
}

/** Definitely typed as "the learner is typing", so a digit shortcut must not steal the key. */
function typingInAField(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (el as HTMLElement).isContentEditable === true
  );
}

/** A single-select list of answers, keyboard-navigable with digit shortcuts and colour-coded on reveal. */
export function ChoiceGroup({
  choices,
  value = null,
  onPick,
  revealed = false,
  disabled = false,
  digitKeys = true,
}: ChoiceGroupProps) {
  const frozen = disabled || revealed;

  useEffect(() => {
    if (!digitKeys || frozen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (typingInAField()) return;
      const index = "123456789".indexOf(event.key);
      if (index === -1 || index >= choices.length) return;
      const choice = choices[index];
      if (!choice) return;
      event.preventDefault();
      onPick(choice.id, choice);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [choices, digitKeys, frozen, onPick]);

  return (
    <ul className="sc-choices" role="list">
      {choices.map((choice, index) => {
        const classes = ["sc-choice"];
        if (value === choice.id) classes.push("sc-choice--selected");
        if (revealed && choice.correct) classes.push("sc-choice--correct");
        if (revealed && value === choice.id && !choice.correct) {
          classes.push("sc-choice--incorrect");
        }
        const mark =
          revealed && choice.correct
            ? "✓"
            : revealed && value === choice.id
              ? "✗"
              : index < 9
                ? String(index + 1)
                : "·";
        return (
          <li key={choice.id}>
            <button
              type="button"
              className={classes.join(" ")}
              disabled={frozen}
              aria-pressed={value === choice.id}
              onClick={() => onPick(choice.id, choice)}
            >
              <span className="sc-choice__key" aria-hidden="true">
                {mark}
              </span>
              <span className="sc-choice__text">{choice.label}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
