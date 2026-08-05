import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CardBrief, GenerateResult, StageEvent } from "../shared/types";
import { CardFrame, type CardFramePhase } from "./CardFrame";
import { fixCard, generateCard, keepCard, type GenerateEvents } from "./generateApi";
import { Overlay } from "./Overlay";
import { readCardTheme } from "./theme";
import { randomSeed, uid } from "../shared/uid";

/**
 * Journey 1 (SPEC §6): describe a card, watch it get written, preview it live,
 * then Keep / Regenerate / Fix.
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

const STAGE_LABEL: Record<StageEvent["stage"], string> = {
  brief: "Writing the brief",
  implementation: "Implementing the card",
  checks: "Checking the card",
  save: "Saving",
};

function StageList({ stages, busy }: { stages: StageEvent[]; busy: boolean }) {
  if (stages.length === 0) return null;
  return (
    <ol className="flex flex-col gap-1 rounded-[10px] bg-surface-alt px-3.5 py-2.5 text-[13px]">
      {stages.map((s, i) => (
        <li key={i} className="flex gap-2">
          <span
            className={
              s.status === "done"
                ? "text-success"
                : s.status === "retry"
                  ? "text-warn-fg"
                  : "text-muted"
            }
          >
            {s.status === "done" ? "✓" : s.status === "retry" ? "↻" : "·"}
          </span>
          <span className="min-w-0">
            {STAGE_LABEL[s.stage]}
            {s.status === "retry" && " — failed checks, repairing"}
            {s.detail && <span className="text-muted"> — {s.detail}</span>}
          </span>
        </li>
      ))}
      {busy && <li className="pl-5 text-muted">working…</li>}
    </ol>
  );
}

function BriefSummary({ brief }: { brief: CardBrief }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-border px-3.5 py-2.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <strong className="text-[15px]">{brief.title}</strong>
        <span className="tag">{brief.archetype}</span>
        <span className="tag">{brief.scheduling}</span>
        {brief.randomization && <span className="tag">randomized</span>}
      </div>
      <p className="text-[13px] text-muted">{brief.objective}</p>
    </div>
  );
}

interface Props {
  deckId: string;
  onClose: () => void;
  /** Called after a card is written to disk, so the deck list can refresh. */
  onSaved: (cardId: string) => void;
}

export function GeneratePanel({ deckId, onClose, onSaved }: Props) {
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<StageEvent[]>([]);
  const [brief, setBrief] = useState<CardBrief | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showFix, setShowFix] = useState(false);
  const [complaint, setComplaint] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState<
    "waiting" | "ready" | "timeout" | "runtime-timeout"
  >("waiting");
  const [phase, setPhase] = useState<CardFramePhase | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const abort = useRef<AbortController | null>(null);
  const theme = useMemo(() => readCardTheme(), []);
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
    onError: setError,
  };

  const start = useCallback(
    (run: (events: GenerateEvents, signal: AbortSignal) => Promise<void>) => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      setError(null);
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
    setSaving(true);
    setError(null);
    try {
      const saved = await keepCard({
        deckId,
        brief: result.brief,
        meta: result.meta,
        source: result.source,
        userPrompt: prompt.trim(),
      });
      onSaved(saved.cardId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const busy = running || saving;

  return (
    <Overlay
      title="New card"
      subtitle={`Deck “${deckId}”`}
      onClose={onClose}
      closeDisabled={busy}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] text-muted">
          What should this card teach?
        </span>
        <textarea
          className="min-h-[72px] w-full resize-y rounded-[10px] border border-border bg-surface-alt px-3 py-2 font-sans text-[15px] text-fg outline-none focus:border-accent"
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
      </label>

      <div className="flex flex-wrap gap-2">
        <button
          className="btn btn-primary"
          disabled={busy || prompt.trim().length === 0}
          onClick={onGenerate}
        >
          {running ? "Generating…" : result ? "Regenerate" : "Generate"}
        </button>
        {result && (
          <>
            <button className="btn" disabled={busy} onClick={onKeep}>
              {saving ? "Saving…" : "Keep"}
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => setShowFix((v) => !v)}
            >
              Fix…
            </button>
          </>
        )}
      </div>

      {showFix && result && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-border px-3.5 py-3">
          <span className="text-[13px] text-muted">
            What is wrong with it? The brief stays the same — only the
            implementation is redone.
          </span>
          <textarea
            className="min-h-[60px] w-full resize-y rounded-[10px] border border-border bg-surface-alt px-3 py-2 font-sans text-[15px] text-fg outline-none focus:border-accent"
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

      <StageList stages={stages} busy={running} />

      {error && (
        <div className="banner">
          <span className="min-w-0">{error}</span>
          <button className="btn btn-sm btn-ghost" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {brief && <BriefSummary brief={brief} />}

      {result && (
        <div className="flex flex-col gap-2">
          {result.warnings.map((w) => (
            <p className="text-[13px] text-muted" key={w}>
              {w}
            </p>
          ))}

          {ready === "timeout" && (
            <div className="banner">
              <span>
                The card never sent <code>card:ready</code> within{" "}
                {READY_TIMEOUT_MS / 1000}s of its frame mounting — it probably
                threw on load. Fix or regenerate it.
              </span>
            </div>
          )}
          {ready === "runtime-timeout" && (
            <div className="banner">
              <span>
                The card runtime has not finished loading after{" "}
                {RUNTIME_TIMEOUT_MS / 1000}s. This is the host’s vendor chunk
                fetch, not the card: check that the server is still up. The card
                itself has not been judged.
              </span>
            </div>
          )}
          {phase === "loading" && ready === "waiting" && (
            <p className="text-[13px] text-muted">
              Loading the card runtime… the first react card after a server
              start builds the vendor chunks, which takes a few seconds.
            </p>
          )}
          {note && <p className="text-[13px] text-muted">{note}</p>}

          <div className="flex min-h-[420px] flex-col">
            {/* `key` includes the compiled bundle so a react preview that is
                regenerated remounts from scratch rather than reusing a frame
                that already sent card:ready. */}
            <CardFrame
              key={`${result.meta.id}-${attempt}`}
              meta={result.meta}
              js={result.js}
              sessionId={sessionId}
              seed={seed}
              theme={theme}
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

          <p className="text-[13px] text-muted">
            Nothing is saved until you press Keep. Model: {result.model}
          </p>
        </div>
      )}
    </Overlay>
  );
}
