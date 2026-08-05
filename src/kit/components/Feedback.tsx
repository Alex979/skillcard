import type { ReactNode } from "react";

export type FeedbackTone = "right" | "close" | "wrong" | "neutral";

export interface FeedbackProps {
  tone: FeedbackTone;
  /** Defaults to a sensible headline for the tone. Pass `null` for none. */
  title?: ReactNode;
  /** Why it was right or wrong — a bare "Incorrect" teaches nothing. */
  children: ReactNode;
}

const DEFAULT_TITLE: Record<FeedbackTone, string | null> = {
  right: "Correct",
  close: "Close",
  wrong: "Not quite",
  neutral: null,
};

/** The verdict banner after an answer — tone-coloured, and required to say *why*. */
export function Feedback({ tone, title, children }: FeedbackProps) {
  const heading = title === undefined ? DEFAULT_TITLE[tone] : title;
  return (
    <div className={`sc-feedback sc-feedback--${tone}`} role="status">
      {heading && <span className="sc-feedback__title">{heading}</span>}
      <p className="sc-feedback__body">{children}</p>
    </div>
  );
}
