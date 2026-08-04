import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DeckBuildSummary,
  DeckCardProgress,
  DeckPlan,
  StageEvent,
} from "../shared/types";
import { generateDeck, type GenerateEvents } from "./generateApi";
import { Overlay } from "./Overlay";

/**
 * Journey 2 (SPEC §6): a goal in, a whole deck out.
 *
 * The orchestrator plans the deck first — the plan is shown as soon as it
 * arrives, so the user can read the curriculum while the cards are still being
 * written. Deck-mode cards are auto-saved after the static checks (no serial
 * previews); a card that fails is reported and the build continues, and the
 * repair path is the per-card Fix affordance afterwards.
 */

type Row = DeckCardProgress;

interface Props {
  onClose: () => void;
  /** Called once the build finishes, so the deck list can refresh. */
  onBuilt: (summary: DeckBuildSummary) => void;
}

export function NewDeckPanel({ onClose, onBuilt }: Props) {
  const [prompt, setPrompt] = useState("");
  const [deckId, setDeckId] = useState("");
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<StageEvent[]>([]);
  const [plan, setPlan] = useState<DeckPlan | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<DeckBuildSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const start = useCallback(() => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setStages([]);
    setPlan(null);
    setRows([]);
    setSummary(null);
    setRunning(true);

    const events: GenerateEvents = {
      onStage: (event) => setStages((list) => [...list, event]),
      onPlan: (p) => {
        setPlan(p);
        setRows(
          p.cards.map((card, index) => ({
            index,
            title: card.title,
            status: "start" as const,
          })),
        );
      },
      onCard: (card) =>
        setRows((list) =>
          list.map((row) => (row.index === card.index ? card : row)),
        ),
      onDone: (done) => {
        setSummary(done);
        onBuilt(done);
      },
      onError: setError,
    };

    void generateDeck(
      {
        prompt: prompt.trim(),
        ...(deckId.trim() ? { deckId: deckId.trim() } : {}),
      },
      events,
      controller.signal,
    ).finally(() => {
      if (!controller.signal.aborted) setRunning(false);
    });
  }, [prompt, deckId, onBuilt]);

  const planning = running && !plan;

  return (
    <Overlay
      title="New deck"
      subtitle="Describe what you want to learn; the orchestrator plans the cards."
      onClose={onClose}
      closeDisabled={running}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] text-muted">What do you want to learn?</span>
        <textarea
          className="min-h-[72px] w-full resize-y rounded-[10px] border border-border bg-surface-alt px-3 py-2 font-sans text-[15px] text-fg outline-none focus:border-accent"
          placeholder="e.g. the fundamentals of HTTP caching, enough to debug a stale CDN response"
          value={prompt}
          disabled={running}
          autoFocus
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[200px] flex-1 flex-col gap-1.5">
          <span className="text-[13px] text-muted">
            Deck id (optional — the planner picks one)
          </span>
          <input
            className="w-full rounded-[10px] border border-border bg-surface-alt px-3 py-2 font-mono text-[14px] text-fg outline-none focus:border-accent"
            placeholder="http-caching"
            value={deckId}
            disabled={running}
            onChange={(e) => setDeckId(e.target.value)}
          />
        </label>
        <button
          className="btn btn-primary"
          disabled={running || prompt.trim().length === 0}
          onClick={start}
        >
          {running ? "Building…" : summary ? "Build again" : "Build deck"}
        </button>
      </div>

      {planning && (
        <p className="text-[13px] text-muted">
          {stages.length === 0
            ? "Starting…"
            : "Planning the deck — the cards start building as soon as the plan lands…"}
        </p>
      )}

      {error && (
        <div className="banner">
          <span className="min-w-0">{error}</span>
          <button className="btn btn-sm btn-ghost" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {plan && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <strong className="text-[15px]">{plan.deckTitle}</strong>
            <code className="font-mono text-[13px] text-muted">{plan.deckId}</code>
          </div>
          {plan.rationale && (
            <p className="text-[13px] text-muted">{plan.rationale}</p>
          )}

          <ul className="flex flex-col gap-1.5">
            {rows.map((row) => {
              const brief = plan.cards[row.index];
              return (
                <li
                  className="flex flex-col gap-1 rounded-lg bg-surface-alt px-3 py-2"
                  key={row.index}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={
                        row.status === "ok"
                          ? "text-success"
                          : row.status === "failed"
                            ? "text-danger"
                            : "text-muted"
                      }
                    >
                      {row.status === "ok" ? "✓" : row.status === "failed" ? "✕" : "·"}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{row.title}</span>
                    {brief && <span className="tag">{brief.archetype}</span>}
                  </div>
                  {row.error && (
                    <p className="pl-6 text-[13px] text-danger">{row.error}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {summary && (
        <p className="text-[13px]">
          Saved {summary.saved} card{summary.saved === 1 ? "" : "s"} to{" "}
          <code className="font-mono">decks/{summary.deckId}</code>
          {summary.failed > 0 && (
            <span className="text-danger">
              {" "}
              — {summary.failed} card{summary.failed === 1 ? "" : "s"} failed and{" "}
              {summary.failed === 1 ? "was" : "were"} not saved.
            </span>
          )}
        </p>
      )}
    </Overlay>
  );
}
