/**
 * `@skillcard/kit` — the runtime and component library every `format: "react"`
 * card is written against (SPEC §3).
 *
 * A card is one `card.tsx` whose default export is a React component. It may
 * import from `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`,
 * `@skillcard/kit` and `three` — nothing else, because the card frame is an
 * opaque origin with no network access. The kit's runtime (not the card) owns
 * the lifecycle: it applies the host theme, injects the base stylesheet, mounts
 * the card inside an error boundary, sends `card:ready`, and guards
 * `card:complete` against firing twice.
 *
 * Styling is plain CSS over the `--sc-*` design tokens. There is no Tailwind
 * inside a card.
 */

export { useCard } from "./context";
export type { CardApi } from "./context";

export { useLlm } from "./hooks/useLlm";
export type { LlmRequest, LlmResult, UseLlm } from "./hooks/useLlm";

export { useGrade } from "./hooks/useGrade";
export type { GradeResult, UseGrade } from "./hooks/useGrade";

export { mulberry32, pick, randInt, shuffle } from "./rand";

export { Button } from "./components/Button";
export type { ButtonProps, ButtonVariant } from "./components/Button";

export { CardShell } from "./components/CardShell";
export type { CardShellProps } from "./components/CardShell";

export { ChoiceGroup } from "./components/ChoiceGroup";
export type { Choice, ChoiceGroupProps } from "./components/ChoiceGroup";

export { CodeRunner } from "./components/CodeRunner";
export type {
  CodeCase,
  CodeCaseOutcome,
  CodeRunSummary,
  CodeRunnerProps,
} from "./components/CodeRunner";

export { Feedback } from "./components/Feedback";
export type { FeedbackProps, FeedbackTone } from "./components/Feedback";

export { FreeResponse } from "./components/FreeResponse";
export type {
  FreeResponseOutcome,
  FreeResponseProps,
} from "./components/FreeResponse";

export { LlmStream } from "./components/LlmStream";
export type { LlmStreamProps } from "./components/LlmStream";

export { RevealPanel } from "./components/RevealPanel";
export type { RevealPanelProps } from "./components/RevealPanel";

export { SelfGrade } from "./components/SelfGrade";
export type { SelfGradeProps } from "./components/SelfGrade";

export type {
  CardMeta,
  Grade,
  Outcome,
  Theme,
  Verdict,
} from "../shared/types";
