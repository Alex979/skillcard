import type { ReactNode } from "react";
import { Overlay } from "./Overlay";

interface Props {
  title: string;
  /** What the action will actually do, in plain words. */
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * A destructive-action confirmation, on the same sheet as every other modal.
 * Replaces `window.confirm`, which is the one piece of chrome the browser
 * refuses to let the desk style.
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: Props) {
  return (
    <Overlay title={title} size="sm" hideClose onClose={onCancel}>
      <div className="text-muted text-[14.5px] leading-relaxed">{body}</div>
      <div className="flex items-center justify-end gap-2">
        {/* Cancel holds the focus, not the confirm: both questions this asks
            are irreversible, and Escape-then-Enter (or Enter alone, on a
            dialog that has only just appeared) must not be a way to answer
            yes to something nobody has read yet. */}
        <button className="btn btn-ghost" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="btn btn-danger" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Overlay>
  );
}
