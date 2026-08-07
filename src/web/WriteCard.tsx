import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CardBrief,
  GenerateResult,
  GenerateStage,
  StageEvent,
} from "../shared/types";
import { CardFrame, type CardFramePhase } from "./CardFrame";
import { archetypeTag } from "./deckView";
import { fixCard, generateCard, keepCard, type GenerateEvents } from "./generateApi";
import { randomSeed, uid } from "../shared/uid";
import {
  Icon,
  Pipeline,
  SPARKLE,
  WritingDesk,
  type LeaveWarning,
  type PipeStatus,
} from "./WritingDesk";

/**
 * Journey 1 (SPEC §6) on the writing desk (docs/design.md §6.4): describe a
 * card, watch it get written, preview it live, then Keep / Regenerate / Fix.
 *
 * The preview is not decoration — it is the second half of validation. The
 * server has no browser, so the previewing client is what proves the card
 * actually loads: `card:ready` must arrive within {@link READY_TIMEOUT_MS}, and
 * a `card:error` is surfaced rather than swallowed. A `card:complete` here only
 * reports the outcome; it deliberately does **not** post a review, because
 * nothing has been saved and there is no scheduler state to advance.
 */

/**
 * How long the card itself gets to send `card:ready` — timed from the moment
 * the iframe is actually mounted, not from the moment the result arrives.
 *
 * Those are very different instants for a react card: the frame first has to
 * fetch the vendor chunks, and the first one after a server start pays for a
 * cold `Bun.build`. Timing from the result made a perfectly good card look like
 * it threw on load, and that verdict fed the repair loop.
 */
const READY_TIMEOUT_MS = 5000;

/** The separate, much looser budget for fetching/building the vendor chunks. */
const RUNTIME_TIMEOUT_MS = 45000;

/**
 * Where the card stands with the disk. Keep is the only thing that writes one,
 * and a `failed` that survives the error banner being dismissed is what keeps
 * the Saving row from quietly reverting to "not started".
 */
type SaveState = "idle" | "saving" | "saved" | "failed";

const SCHEDULING_TAG = {
  srs: "Spaced",
  interval: "Interval",
  adhoc: "On demand",
} as const;

/** The brief as an editorial block: what was commissioned, in the margin. */
function Brief({ brief }: { brief: CardBrief }) {
  return (
    <div className="border-border mt-6 border-t pt-5">
      <p className="brief-kicker">The brief</p>
      <h3 className="brief-title mt-2.5">{brief.title}</h3>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <span className="tag tag-ink">{archetypeTag(brief.archetype)}</span>
        <span className="tag">
          {SCHEDULING_TAG[brief.scheduling] ?? brief.scheduling}
        </span>
        {brief.randomization && <span className="tag">Randomized</span>}
      </div>
      <p className="brief-obj mt-4">{brief.objective}</p>
    </div>
  );
}

interface Props {
  deckId: string;
  /** What the deck is called on the desk — the id is not a name. */
  deckTitle: string;
  onExit: () => void;
  /** Called after a card is written to disk, so the deck list can refresh. */
  onSaved: (cardId: string) => void;
}

export function WriteCard({ deckId, deckTitle, onExit, onSaved }: Props) {
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<StageEvent[]>([]);
  const [brief, setBrief] = useState<CardBrief | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The run ended badly. Kept rather than inferred from `error`, which the user
   * can dismiss — the pipeline should not un-fail a stage because the banner
   * was cleared, and a stage stuck on `live` spins forever.
   */
  const [runFailed, setRunFailed] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [showFix, setShowFix] = useState(false);
  const [complaint, setComplaint] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState<
    "waiting" | "ready" | "timeout" | "runtime-timeout"
  >("waiting");
  const [phase, setPhase] = useState<CardFramePhase | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const abort = useRef<AbortController | null>(null);
  const seed = useMemo(() => randomSeed(), [attempt]);
  const sessionId = useMemo(() => uid("preview_"), [attempt]);

  useEffect(() => () => abort.current?.abort(), []);

  // The load check. Restarted on every new preview via `attempt`, and armed off
  // the frame's phase: the runtime gets its own (long) budget, the card gets the
  // strict one only once there is an iframe that could answer.
  useEffect(() => {
    if (!result || ready !== "waiting") return;
    if (phase === null || phase === "failed") return; // nothing to wait for
    const stuckRuntime = phase === "loading";
    const timer = window.setTimeout(
      () =>
        setReady((r) =>
          r === "waiting" ? (stuckRuntime ? "runtime-timeout" : "timeout") : r,
        ),
      stuckRuntime ? RUNTIME_TIMEOUT_MS : READY_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [result, attempt, phase, ready]);

  const events: GenerateEvents = {
    onStage: (event) => setStages((list) => [...list, event]),
    onBrief: setBrief,
    onResult: (r) => {
      setResult(r);
      setReady("waiting");
      setPhase(null);
      setNote(null);
      setShowFix(false);
      setAttempt((n) => n + 1);
    },
    onError: (message) => {
      setError(message);
      setRunFailed(true);
    },
  };

  const start = useCallback(
    (run: (events: GenerateEvents, signal: AbortSignal) => Promise<void>) => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      setError(null);
      setRunFailed(false);
      setSaveState("idle");
      setStages([]);
      setRunning(true);
      void run(events, controller.signal).finally(() => {
        if (!controller.signal.aborted) setRunning(false);
      });
    },
    // `events` closes over setState only, all of which are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const onGenerate = () =>
    start((e, signal) => generateCard({ deckId, prompt: prompt.trim() }, e, signal));

  const onFix = () => {
    if (!result || !complaint.trim()) return;
    const text = complaint.trim();
    setComplaint("");
    start((e, signal) =>
      fixCard({ brief: result.brief, source: result.source, complaint: text }, e, signal),
    );
  };

  const onKeep = async () => {
    if (!result) return;
    setSaveState("saving");
    setError(null);
    try {
      const saved = await keepCard({
        deckId,
        brief: result.brief,
        meta: result.meta,
        source: result.source,
        userPrompt: prompt.trim(),
      });
      setSaveState("saved");
      onSaved(saved.cardId);
    } catch (err) {
      setError((err as Error).message);
      setSaveState("failed");
    }
  };

  const saving = saveState === "saving";
  const busy = running || saving;

  /**
   * A written card lives on this page and nowhere else until Keep writes it
   * down, so leaving with one on screen throws it away — a different loss from
   * abandoning a run, and worth saying so.
   */
  const leaveWarning: LeaveWarning | null = saving
    ? {
        title: "Stop saving?",
        confirmLabel: "Stop and leave",
        body: "The card is still being saved. Leaving now abandons the request — it may or may not have landed.",
      }
    : running
      ? {
          title: "Stop generating?",
          confirmLabel: "Stop and leave",
          body: "This card is still being written. Leaving abandons the run, and nothing has been saved.",
        }
      : result && saveState !== "saved"
        ? {
            title: "Discard this card?",
            confirmLabel: "Discard and leave",
            body: "This card has been written but not kept, so it exists only on this page. Leaving throws it away.",
          }
        : null;

  /**
   * Saving is the one stage the stream never narrates — `/api/generate` writes
   * nothing, and Keep is a plain request — so the page reports it from the Keep
   * call. A brief carried over from an earlier run counts as written, which is
   * what a Fix leaves behind: it re-runs the implementation only.
   */
  const override: Partial<Record<GenerateStage, PipeStatus>> = {};
  if (brief && !stages.some((s) => s.stage === "brief")) override.brief = "done";
  if (saving) override.save = "live";
  else if (saveState === "failed") override.save = "failed";

  return (
    <WritingDesk
      backLabel={deckTitle}
      onExit={onExit}
      leaveWarning={leaveWarning}
      markSeed={deckId}
      subtitle={
        <>
          Commission a card for <em>{deckTitle}</em>
        </>
      }
    >
      {/* left — the commission */}
      <div className="min-w-0">
        <label className="wd-label mb-3" htmlFor="wd-prompt">
          What should this card teach?
        </label>
        <textarea
          id="wd-prompt"
          className="wd-sheet-input min-h-[132px] resize-y"
          placeholder="e.g. a multiple-choice card on HTTP caching headers"
          value={prompt}
          disabled={busy}
          autoFocus
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim()) {
              onGenerate();
            }
          }}
        />

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {result ? (
            <>
              <button className="btn btn-primary" disabled={busy} onClick={onKeep}>
                <Icon d={SPARKLE} />
                {saving ? "Saving…" : "Keep"}
              </button>
              <button
                className="btn btn-ghost"
                disabled={busy || prompt.trim().length === 0}
                onClick={onGenerate}
              >
                {running ? "Generating…" : "Regenerate"}
              </button>
              <button
                className="btn btn-quiet"
                disabled={busy}
                onClick={() => setShowFix((v) => !v)}
              >
                Fix…
              </button>
            </>
          ) : (
            <button
              className="btn btn-primary"
              disabled={busy || prompt.trim().length === 0}
              onClick={onGenerate}
            >
              <Icon d={SPARKLE} />
              {running ? "Generating…" : "Generate"}
            </button>
          )}
        </div>

        {showFix && result && (
          <div className="border-border mt-5 flex flex-col gap-2.5 border-t pt-5">
            <span className="text-muted text-[13.5px]">
              What is wrong with it? The brief stays the same — only the
              implementation is redone.
            </span>
            <textarea
              className="wd-sheet-input min-h-[76px] resize-y"
              placeholder="e.g. the Continue button never appears after answering"
              value={complaint}
              disabled={busy}
              autoFocus
              onChange={(e) => setComplaint(e.target.value)}
            />
            <button
              className="btn btn-sm self-start"
              disabled={busy || complaint.trim().length === 0}
              onClick={onFix}
            >
              Send fix
            </button>
          </div>
        )}

        {error && (
          <div className="banner mt-5">
            <span className="min-w-0">{error}</span>
            <button
              className="btn btn-sm btn-ghost shrink-0"
              onClick={() => setError(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="mt-7">
          <Pipeline stages={stages} failed={runFailed} override={override} />
        </div>

        {brief && <Brief brief={brief} />}
      </div>

      {/* right — the proof */}
      <div className="flex min-w-0 flex-col">
        <span className="wd-label mb-3">
          Preview — the card must boot here to pass
        </span>

        {result?.warnings.map((w) => (
          <p className="text-muted mb-2 text-[13px]" key={w}>
            {w}
          </p>
        ))}

        {result && ready === "timeout" && (
          <div className="banner mb-3">
            <span>
              The card never sent <code>card:ready</code> within{" "}
              {READY_TIMEOUT_MS / 1000}s of its frame mounting — it probably
              threw on load. Fix or regenerate it.
            </span>
          </div>
        )}
        {result && ready === "runtime-timeout" && (
          <div className="banner mb-3">
            <span>
              The card runtime has not finished loading after{" "}
              {RUNTIME_TIMEOUT_MS / 1000}s. This is the host’s vendor chunk
              fetch, not the card: check that the server is still up. The card
              itself has not been judged.
            </span>
          </div>
        )}
        {result && phase === "loading" && ready === "waiting" && (
          <p className="text-muted mb-2 text-[13px]">
            Loading the card runtime… the first react card after a server start
            builds the vendor chunks, which takes a few seconds.
          </p>
        )}
        {result && note && <p className="text-muted mb-2 text-[13px]">{note}</p>}

        {result ? (
          <div className="card-sheet">
            {/* `key` includes the compiled bundle so a react preview that is
                regenerated remounts from scratch rather than reusing a frame
                that already sent card:ready. */}
            <CardFrame
              key={`${result.meta.id}-${attempt}`}
              meta={result.meta}
              js={result.js}
              sessionId={sessionId}
              seed={seed}
              onReady={() => setReady("ready")}
              onPhase={setPhase}
              onComplete={(outcome) =>
                setNote(
                  `Card completed${outcome?.grade ? ` with grade “${outcome.grade}”` : ""}` +
                    `${outcome?.detail ? ` — ${outcome.detail}` : ""}. ` +
                    `This is a preview, so no review was recorded.`,
                )
              }
              onError={(message) => setError(`The card reported: ${message}`)}
            />
          </div>
        ) : (
          <div className="card-frame flex items-center justify-center p-8 text-center">
            <p className="display-em text-muted max-w-[30ch] text-[17px] leading-[1.45]">
              {running
                ? "The card is being written. It will boot here when it is ready."
                : "Nothing to prove yet. Describe the card and press generate."}
            </p>
          </div>
        )}

        <p className="proof-note mt-3">
          Nothing is saved until you press Keep
          {result && ` · ${result.model}`}
        </p>
      </div>
    </WritingDesk>
  );
}
