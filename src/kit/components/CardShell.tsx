import type { ReactNode } from "react";
import { useCard } from "../context";

export interface CardShellProps {
  /** The question or task, in one line. */
  title: ReactNode;
  /**
   * Small uppercase label above the title. Defaults to `meta.topic`, which is
   * what the hand-authored cards show.
   */
  eyebrow?: ReactNode;
  /** One or two sentences of setup under the title. */
  subtitle?: ReactNode;
  /** Widen the column to 880px, for editor- or canvas-style cards. */
  wide?: boolean;
  children?: ReactNode;
}

/** The centred, themed page frame every card lives in — eyebrow, title, subtitle, then content. */
export function CardShell({
  title,
  eyebrow,
  subtitle,
  wide = false,
  children,
}: CardShellProps) {
  const { meta } = useCard();
  const label = eyebrow ?? meta.topic ?? meta.archetype;
  return (
    <main className={wide ? "sc-shell sc-shell--wide" : "sc-shell"}>
      {label && <div className="sc-eyebrow">{label}</div>}
      <h1 className="sc-title">{title}</h1>
      {subtitle && <p className="sc-sub">{subtitle}</p>}
      {children}
    </main>
  );
}
