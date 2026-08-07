import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { GenerateStage, StageEvent } from "../shared/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { DeckMark } from "./DeckMark";
import { Masthead } from "./Masthead";
import { useLeaveGuard } from "./router";

/**
 * The writing desk (docs/design.md §6.4) — the page both generation journeys
 * are commissioned from.
 *
 * It replaced a modal, and the replacement is the point: generation takes
 * minutes, produces a full card that has to be *read*, and is the only thing
 * the user is doing while it runs. A dialog framed that as an interruption of
 * the library; a page frames it as the work.
 *
 * This module owns the page furniture common to both journeys — masthead with
 * the way back, the editorial header, the two-column measure, the marginal
 * stem — plus the pipeline margin notes, which are the same four stages in
 * both flows.
 */

/** Phosphor-thin proportions: 20-unit box, 1.25 stroke (see `.ico`). */
const ARROW_LEFT = "M11 5.5 6.5 10l4.5 4.5M6.6 10H15";
export const SPARKLE =
  "m10 3.4 1.7 4.5 4.5 1.7-4.5 1.7L10 15.8l-1.7-4.5-4.5-1.7 4.5-1.7z";

export function Icon({ d }: { d: string }) {
  return (
    <svg className="ico ico-sm" viewBox="0 0 20 20" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* The pipeline, as margin notes                                       */
/* ------------------------------------------------------------------ */

/** How a stage is drawn, which is not quite how the server narrates it. */
export type PipeStatus = "pending" | "live" | "done" | "retry" | "failed";

const STAGE_ORDER: GenerateStage[] = [
  "brief",
  "implementation",
  "checks",
  "save",
];

const STAGE_LABEL: Record<GenerateStage, string> = {
  brief: "Writing the brief",
  implementation: "Implementing the card",
  checks: "Checking the card",
  save: "Saving",
};

interface PipelineProps {
  /** The `stage` events exactly as they arrived, in order. */
  stages: StageEvent[];
  /** The run ended badly: whatever was in flight never finished. */
  failed?: boolean;
  /**
   * Stages the stream does not narrate. `/api/generate` never emits `save` —
   * saving is the separate Keep request — so the page reports that one itself.
   */
  override?: Partial<Record<GenerateStage, PipeStatus>>;
  /** Which rows to draw, and what to call them. */
  order?: GenerateStage[];
  labels?: Partial<Record<GenerateStage, string>>;
}

const CLASS: Record<PipeStatus, string> = {
  pending: "",
  live: "pipe-live",
  done: "pipe-done",
  retry: "pipe-retry",
  failed: "pipe-failed",
};

/** The same distinction the glyph and the colour make, in words. */
const STATUS_TEXT: Record<PipeStatus, string> = {
  pending: "not started",
  live: "in progress",
  done: "done",
  retry: "retrying",
  failed: "failed",
};

function Glyph({ status }: { status: PipeStatus }) {
  if (status === "done") {
    return (
      <svg viewBox="0 0 14 14" width="12" height="12" className="pipe-check">
        <path d="m2.5 7.3 3 3L11.5 3.6" />
      </svg>
    );
  }
  if (status === "live") {
    return (
      <svg viewBox="0 0 14 14" className="pipe-spin">
        <path d="M12 7a5 5 0 1 1-1.9-3.9" />
        <path d="M12.4 1.6v2.8H9.6" />
      </svg>
    );
  }
  if (status === "retry") return <>↻</>;
  if (status === "failed") return <>✕</>;
  return <>·</>;
}

/**
 * The stages against a hairline spine. Derived from the event list rather than
 * kept as state: the last event for a stage is its status, `start` means "still
 * in flight", and a run that errored marks whatever was in flight as failed.
 */
export function Pipeline({
  stages,
  failed,
  override,
  order = STAGE_ORDER,
  labels,
}: PipelineProps) {
  const seen = new Map<GenerateStage, { status: PipeStatus; detail?: string }>();
  for (const event of stages) {
    seen.set(event.stage, {
      status:
        event.status === "done"
          ? "done"
          : event.status === "retry"
            ? "retry"
            : "live",
      ...(event.detail ? { detail: event.detail } : {}),
    });
  }

  const rows = order.map((stage) => {
    const entry = seen.get(stage);
    let status: PipeStatus = entry?.status ?? "pending";
    if (failed && (status === "live" || status === "retry")) {
      status = "failed";
    }
    status = override?.[stage] ?? status;
    return { stage, entry, status, label: labels?.[stage] ?? STAGE_LABEL[stage] };
  });

  /**
   * What the live region says. Derived rather than remembered: the stages run
   * in order, so the furthest-along row is always the one that just changed —
   * and a string that only changes on a transition is a live region that only
   * speaks on a transition.
   */
  const latest = [...rows].reverse().find((row) => row.status !== "pending");

  return (
    <>
      <ol className="pipe">
        {rows.map(({ stage, entry, status, label }) => (
          <li className={`pipe-item ${CLASS[status]}`} key={stage}>
            <span className="pipe-glyph" aria-hidden="true">
              <Glyph status={status} />
            </span>
            <span className="pipe-name">
              {label}
              {/* The colour and the glyph say this; nothing else did. */}
              <span className="sr-only"> — {STATUS_TEXT[status]}</span>
              {entry?.status === "retry" && status !== "done" && (
                <span className="pipe-detail"> — failed checks, repairing</span>
              )}
              {entry?.detail && (
                <span className="pipe-detail"> — {entry.detail}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
      <p className="sr-only" role="status">
        {latest ? `${latest.label} — ${STATUS_TEXT[latest.status]}` : ""}
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

/** What leaving would cost, in the words the confirmation uses. */
export interface LeaveWarning {
  title: string;
  body: ReactNode;
  confirmLabel: string;
}

interface Props {
  /** Where the way back leads — the deck's own name, or the library. */
  backLabel: string;
  onExit: () => void;
  /**
   * What leaving costs right now, or `null` when it costs nothing. Read live,
   * not captured when the question is asked: a run that finishes (or fails)
   * while the confirmation is up re-words it, so what is on screen is always
   * what confirming would actually do.
   */
  leaveWarning: LeaveWarning | null;
  subtitle: ReactNode;
  /** Seeds the marginal stem — the deck being written for. */
  markSeed: string;
  /** Exactly two children: the commission, then the proof. */
  children: ReactNode;
}

export function WritingDesk({
  backLabel,
  onExit,
  leaveWarning,
  subtitle,
  markSeed,
  children,
}: Props) {
  /**
   * Leaving mid-run used to be blocked outright, which left the only way out of
   * a stuck generation as a page reload. It is a question now instead — but
   * still a question: whatever is on the desk is abandoned either way, so it is
   * never silent.
   */
  const [leaving, setLeaving] = useState(false);
  const exit = () => (leaveWarning ? setLeaving(true) : onExit());

  /**
   * The browser's back button asks the same question, through the same dialog.
   * The router holds the desk in place while it is up; answering yes runs the
   * navigation the user actually asked for, which is not necessarily the
   * library — so it is kept here rather than folded into `onExit`.
   */
  const pendingLeave = useRef<(() => void) | null>(null);
  const askBeforeLeaving = useCallback((proceed: () => void) => {
    pendingLeave.current = proceed;
    setLeaving(true);
    return false;
  }, []);
  useLeaveGuard(leaveWarning ? askBeforeLeaving : null);

  const cancelLeaving = () => {
    pendingLeave.current = null;
    setLeaving(false);
  };

  const confirmLeaving = useCallback(() => {
    const proceed = pendingLeave.current;
    pendingLeave.current = null;
    setLeaving(false);
    if (proceed) proceed();
    else onExit();
  }, [onExit]);

  /**
   * The question can evaporate while it is on screen — a run that fails leaves
   * nothing behind to lose. Answering it for the user is not a liberty: they
   * asked to leave, and the only thing that was holding them is gone.
   */
  useEffect(() => {
    if (leaving && !leaveWarning) confirmLeaving();
  }, [leaving, leaveWarning, confirmLeaving]);

  // Escape is the way out too, exactly like the ← button. Suspended while the
  // confirmation is up, which has its own Escape (cancel) and would otherwise
  // re-open behind itself.
  useEffect(() => {
    if (leaving) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (leaveWarning) setLeaving(true);
      else onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leaving, leaveWarning, onExit]);

  return (
    <>
      <Masthead>
        <button className="btn btn-quiet btn-sm" onClick={exit}>
          <Icon d={ARROW_LEFT} />
          <span className="max-w-[28ch] truncate">{backLabel}</span>
        </button>
      </Masthead>

      <main className="relative isolate mx-auto w-full max-w-6xl overflow-hidden px-4 pb-16 sm:px-6">
        {/* Marginalia: one oversized stem, cropped by the page corner. */}
        <div className="mark mark-ghost -z-10" aria-hidden="true">
          <DeckMark deckId={markSeed} />
        </div>

        <header className="border-border border-b pt-8 pb-6">
          <h2 className="wd-title">The writing desk</h2>
          <p className="wd-sub mt-2">{subtitle}</p>
        </header>

        <div className="grid gap-8 pt-6 min-[1100px]:grid-cols-[5fr_7fr] min-[1100px]:gap-12">
          {children}
        </div>
      </main>

      {leaving && leaveWarning && (
        <ConfirmDialog
          title={leaveWarning.title}
          confirmLabel={leaveWarning.confirmLabel}
          onCancel={cancelLeaving}
          onConfirm={confirmLeaving}
          body={leaveWarning.body}
        />
      )}
    </>
  );
}
