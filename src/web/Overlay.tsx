import { useEffect, type ReactNode } from "react";

interface Props {
  title: string;
  subtitle?: string;
  /** Blocked while a generation is in flight — closing would orphan the run. */
  onClose: () => void;
  closeDisabled?: boolean;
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
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closeDisabled) onClose();
      }}
    >
      <section
        className="panel my-auto flex w-full max-w-3xl flex-col gap-4"
        role="dialog"
        aria-label={title}
      >
        <header className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">{title}</h2>
            {subtitle && (
              <p className="truncate text-[13px] text-muted">{subtitle}</p>
            )}
          </div>
          <button
            className="btn btn-sm btn-ghost shrink-0 text-muted"
            disabled={closeDisabled}
            onClick={onClose}
          >
            Close
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
