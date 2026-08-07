import { useEffect, useRef, type ReactNode } from "react";

/** Everything the browser will hand focus to, in document order. */
const FOCUSABLE =
  "a[href],button:not([disabled]),input:not([disabled])," +
  "select:not([disabled]),textarea:not([disabled])," +
  '[tabindex]:not([tabindex="-1"])';

function focusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    // Drawn, not merely present: `focus()` on a hidden element does nothing at
    // all, which would strand the cycle on it.
    (el) => el.getClientRects().length > 0,
  );
}

interface Props {
  title: string;
  subtitle?: string;
  /** Blocked while a generation is in flight — closing would orphan the run. */
  onClose: () => void;
  closeDisabled?: boolean;
  /** `sm` is for confirmations; `lg` (default) is the generation sheet. */
  size?: "sm" | "lg";
  /** Suppress the header dismiss when the body already carries a Cancel. */
  hideClose?: boolean;
  children: ReactNode;
}

/**
 * Modal shell for the generation panels. Deliberately its own component: the
 * deck screen and the home screen mount different generation flows, and both
 * want the same "work in progress, everything else can wait" framing.
 */
export function Overlay({
  title,
  subtitle,
  onClose,
  closeDisabled,
  size = "lg",
  hideClose,
  children,
}: Props) {
  const sheet = useRef<HTMLElement>(null);

  /**
   * The sheet takes the keyboard for as long as it is up, and hands it back
   * when it goes: without this, Tab walks onto the screen behind — which is
   * still fully clickable — and closing drops focus to `<body>`.
   */
  useEffect(() => {
    const opener = document.activeElement;
    // React has already honoured any `autoFocus` inside; if nothing asked, the
    // sheet takes it, so the first Tab starts here rather than at the masthead.
    const panel = sheet.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
    return () => {
      // Not if it went with the screen it was on — a confirmed navigation
      // unmounts the button that opened the question.
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !closeDisabled) {
        onClose();
        return;
      }
      const panel = sheet.current;
      if (e.key !== "Tab" || !panel) return;
      const items = focusable(panel);
      const active = document.activeElement;
      const leaving = e.shiftKey ? active === items[0] : active === items.at(-1);
      if (items.length > 0 && !leaving && panel.contains(active)) return;
      e.preventDefault();
      ((e.shiftKey ? items.at(-1) : items[0]) ?? panel).focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, closeDisabled]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[var(--scrim)] p-3 sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closeDisabled) onClose();
      }}
    >
      <section
        className={`panel my-auto flex w-full flex-col gap-4 ${
          size === "sm" ? "max-w-md" : "max-w-3xl"
        }`}
        ref={sheet}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <h2 className="display truncate text-[20px] leading-snug">
              {title}
            </h2>
            {subtitle && (
              <p className="text-muted truncate text-[13px]">{subtitle}</p>
            )}
          </div>
          {!hideClose && (
            <button
              className="btn btn-sm btn-ghost text-muted shrink-0"
              disabled={closeDisabled}
              onClick={onClose}
            >
              Close
            </button>
          )}
        </header>
        {children}
      </section>
    </div>
  );
}
