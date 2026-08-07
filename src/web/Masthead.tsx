import type { ReactNode } from "react";
import { useTheme } from "./theme";

/** Phosphor-thin proportions: 20-unit box, 1.25 stroke (see `.ico`). */
const MOON = "M16.5 12.6A7 7 0 0 1 7.4 3.5a7 7 0 1 0 9.1 9.1Z";
const SUN =
  "M10 6.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6ZM10 1.8v1.9M10 16.3v1.9" +
  "M3.9 3.9l1.4 1.4M14.7 14.7l1.4 1.4M1.8 10h1.9M16.3 10h1.9M3.9 16.1l1.4-1.4" +
  "M14.7 5.3l1.4-1.4";

function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const dark = theme === "dark";
  const label = dark ? "Switch to paper" : "Switch to lamplight";

  return (
    <button
      className="btn btn-icon"
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
    >
      <svg className="ico" viewBox="0 0 20 20" aria-hidden="true">
        <path d={dark ? SUN : MOON} />
      </svg>
    </button>
  );
}

interface Props {
  /** Screen-specific actions, laid out to the left of the theme toggle. */
  children?: ReactNode;
}

/**
 * The persistent top bar (design brief §5.1): wordmark on the left, actions and
 * the theme toggle on the right, a hairline rule underneath. Slim on purpose —
 * 56px — because the desk below it is the product.
 *
 * The bar runs the full width of the frame — it belongs to the folio's edge,
 * not to the content measure below it.
 */
export function Masthead({ children }: Props) {
  return (
    <header className="border-b border-border">
      <div className="flex h-14 w-full items-center gap-3 px-5 sm:px-7">
        <h1 className="display inline-flex items-baseline gap-[7px] text-[20px] leading-none">
          Skillcard
          <span
            className="bg-accent size-[5px] -translate-y-px rounded-full"
            aria-hidden="true"
          />
        </h1>
        <div className="ml-auto flex items-center gap-2">
          {children}
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
