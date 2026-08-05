import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "./Button";

export interface RevealPanelProps {
  /** What is hidden until the learner asks for it. */
  children: ReactNode;
  /** Label on the button that reveals. */
  label?: string;
  /** Controlled mode: when set, the panel does not own its own state. */
  revealed?: boolean;
  onReveal?: () => void;
  /** Bind Enter and Space to reveal while hidden. Default `true`. */
  hotkeys?: boolean;
}

/** The hidden half of a flip card: a button, then the answer, with Enter/Space bound to reveal. */
export function RevealPanel({
  children,
  label = "Show answer",
  revealed,
  onReveal,
  hotkeys = true,
}: RevealPanelProps) {
  const [ownRevealed, setOwnRevealed] = useState(false);
  const isRevealed = revealed ?? ownRevealed;

  function reveal() {
    if (isRevealed) return;
    setOwnRevealed(true);
    onReveal?.();
  }

  useEffect(() => {
    if (!hotkeys || isRevealed) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Enter" && event.key !== " ") return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      // A focused button already handles Enter/Space itself — let it.
      if (el && el.tagName === "BUTTON") return;
      event.preventDefault();
      reveal();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeys, isRevealed]);

  if (!isRevealed) {
    return (
      <div className="sc-actions">
        <Button variant="primary" autoFocus onClick={reveal}>
          {label}
        </Button>
        <p className="sc-hint">Enter or Space works too.</p>
      </div>
    );
  }

  return (
    <div className="sc-reveal">
      <div className="sc-reveal__content">{children}</div>
    </div>
  );
}
