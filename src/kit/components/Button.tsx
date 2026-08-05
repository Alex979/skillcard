import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "default" | "primary" | "ghost";

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> {
  variant?: ButtonVariant;
  /** Tighter padding, for secondary rows of controls. */
  small?: boolean;
  children: ReactNode;
}

/** The themed button every card action uses; `variant="primary"` marks the one obvious next step. */
export function Button({
  variant = "default",
  small = false,
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  const classes = ["sc-btn"];
  if (variant === "primary") classes.push("sc-btn--primary");
  if (variant === "ghost") classes.push("sc-btn--ghost");
  if (small) classes.push("sc-btn--sm");
  return (
    <button type={type} className={classes.join(" ")} {...rest}>
      {children}
    </button>
  );
}
