import { useEffect, type ReactNode } from "react";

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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !closeDisabled) onClose();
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
        role="dialog"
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
