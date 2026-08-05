import type { ReactNode } from "react";

export interface LlmStreamProps {
  /** The object {@link useLlm} returns (or any subset with these three keys). */
  state: { text: string; streaming: boolean; error: string | null };
  /** Small uppercase label above the text. */
  title?: ReactNode;
  /** Shown before the first turn; omit to render nothing until there is text. */
  placeholder?: ReactNode;
}

/** The AI output pane: streamed text with a live cursor, and the error state when the service fails. */
export function LlmStream({ state, title = "AI", placeholder }: LlmStreamProps) {
  const { text, streaming, error } = state;
  if (!text && !streaming && !error) {
    if (!placeholder) return null;
    return (
      <div className="sc-panel">
        <p className="sc-panel__label">{title}</p>
        <p className="sc-panel__body">{placeholder}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="sc-feedback sc-feedback--wrong" role="status">
        <span className="sc-feedback__title">AI unavailable</span>
        <p className="sc-feedback__body">{error}</p>
      </div>
    );
  }

  return (
    <div className="sc-panel" aria-live="polite">
      <p className="sc-panel__label">{title}</p>
      <p
        className={
          streaming
            ? "sc-panel__body sc-stream__body sc-stream--live"
            : "sc-panel__body sc-stream__body"
        }
      >
        {text}
      </p>
    </div>
  );
}
