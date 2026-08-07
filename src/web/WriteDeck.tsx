import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DeckBuildSummary,
  DeckCardProgress,
  DeckPlan,
  StageEvent,
} from "../shared/types";
import { archetypeTag } from "./deckView";
import { generateDeck, type GenerateEvents } from "./generateApi";
import {
  Icon,
  Pipeline,
  SPARKLE,
  WritingDesk,
  type LeaveWarning,
} from "./WritingDesk";

/**
 * Journey 2 (SPEC §6) on the writing desk (docs/design.md §6.4): a goal in, a
 * whole deck out.
 *
 * The orchestrator plans the deck first — the plan is shown as soon as it
 * arrives, so the user can read the curriculum while the cards are still being
 * written. Deck-mode cards are auto-saved after the static checks (no serial
 * previews); a card that fails is reported and the build continues, and the
 * repair path is the per-card Fix affordance afterwards.
 */

type Row = DeckCardProgress;

/** What the build glyph means, for anyone who cannot see it. */
const ROW_STATUS_TEXT: Record<Row["status"], string> = {
  start: "being written",
  ok: "written",
  failed: "failed",
};

interface Props {
  onExit: () => void;
  /** Called once the build finishes, so the deck list can refresh. */
  onBuilt: (summary: DeckBuildSummary) => void;
}

export function WriteDeck({ onExit, onBuilt }: Props) {
  const [prompt, setPrompt] = useState("");
  const [deckId, setDeckId] = useState("");
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<StageEvent[]>([]);
  const [plan, setPlan] = useState<DeckPlan | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<DeckBuildSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The run ended badly. Kept rather than inferred from `error`, which the user
   * can dismiss — dismissing it should not set the planning stage spinning
   * again on a page where nothing is happening.
   */
  const [runFailed, setRunFailed] = useState(false);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const start = useCallback(() => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setRunFailed(false);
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
      onError: (message) => {
        setError(message);
        setRunFailed(true);
      },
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
  const built = rows.filter((r) => r.status !== "start").length;

  /**
   * Only a run in flight is worth asking about. Unlike a card, a deck is never
   * left unsaved on the page: every card is written to disk the moment it
   * passes, so once the build is over there is nothing here to lose.
   */
  const leaveWarning: LeaveWarning | null = !running
    ? null
    : plan
      ? {
          title: "Stop building?",
          confirmLabel: "Stop and leave",
          body: "This deck is still being built. Cards already written have been saved; the rest of the run is abandoned.",
        }
      : {
          title: "Stop planning?",
          confirmLabel: "Stop and leave",
          body: "This deck is still being planned. Leaving abandons the run, and nothing has been saved.",
        };

  return (
    <WritingDesk
      backLabel="Library"
      onExit={onExit}
      leaveWarning={leaveWarning}
      markSeed={plan?.deckId || deckId.trim() || "new-deck"}
      subtitle={<>Commission a deck from something you want to learn</>}
    >
      {/* left — the commission */}
      <div className="min-w-0">
        <label className="wd-label mb-3" htmlFor="wd-goal">
          What do you want to learn?
        </label>
        <textarea
          id="wd-goal"
          className="wd-sheet-input min-h-[132px] resize-y"
          placeholder="e.g. the fundamentals of HTTP caching, enough to debug a stale CDN response"
          value={prompt}
          disabled={running}
          autoFocus
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim()) {
              start();
            }
          }}
        />

        <label className="wd-label mt-5 mb-3" htmlFor="wd-deck-id">
          Deck id — optional, the planner picks one
        </label>
        <input
          id="wd-deck-id"
          className="wd-sheet-input u-mono max-w-[280px]"
          placeholder="http-caching"
          value={deckId}
          disabled={running}
          onChange={(e) => setDeckId(e.target.value)}
        />

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            className="btn btn-primary"
            disabled={running || prompt.trim().length === 0}
            onClick={start}
          >
            <Icon d={SPARKLE} />
            {running ? "Building…" : summary ? "Build again" : "Build deck"}
          </button>
        </div>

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

        {/* The deck stream narrates one stage — the plan. The cards report
            themselves, on the right. */}
        <div className="mt-7">
          <Pipeline
            stages={stages}
            failed={runFailed}
            order={["brief"]}
            labels={{ brief: "Planning the deck" }}
          />
        </div>

        {planning && (
          <p className="text-muted mt-3 text-[13px]">
            {stages.length === 0
              ? "Starting…"
              : "The cards start building as soon as the plan lands."}
          </p>
        )}
      </div>

      {/* right — the plan, as it is built */}
      <div className="flex min-w-0 flex-col">
        <span className="wd-label mb-3">
          The plan — cards are saved as they pass
        </span>

        {!plan ? (
          <div className="card-frame flex items-center justify-center p-8 text-center">
            <p className="display-em text-muted max-w-[30ch] text-[17px] leading-[1.45]">
              {running
                ? "The orchestrator is reading your goal and drawing up a curriculum."
                : "Nothing planned yet. Say what you want to learn and press build."}
            </p>
          </div>
        ) : (
          <div className="panel">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="brief-title">{plan.deckTitle}</h3>
              <code className="u-mono text-muted text-[12.5px]">
                {plan.deckId}
              </code>
            </div>
            {plan.rationale && <p className="brief-obj mt-4">{plan.rationale}</p>}

            <ul className="mt-5">
              {rows.map((row) => {
                const brief = plan.cards[row.index];
                return (
                  <li
                    className={`build-row ${
                      row.status === "ok"
                        ? "build-ok"
                        : row.status === "failed"
                          ? "build-failed"
                          : ""
                    }`}
                    key={row.index}
                  >
                    <span className="build-glyph" aria-hidden="true">
                      {row.status === "ok"
                        ? "✓"
                        : row.status === "failed"
                          ? "✕"
                          : "↻"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="build-title block">
                        {row.title}
                        {/* The glyph and its colour say this; nothing else did. */}
                        <span className="sr-only">
                          {" "}
                          — {ROW_STATUS_TEXT[row.status]}
                        </span>
                      </span>
                      {row.error && (
                        <span className="build-error mt-1 block">
                          {row.error}
                        </span>
                      )}
                    </span>
                    {brief && (
                      <span className="tag">
                        {archetypeTag(brief.archetype)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Already the running tally, so it is also the live region: its text
            changes exactly when a card lands, and never in between. */}
        <p className="proof-note mt-3" role="status">
          {summary ? (
            <>
              Saved {summary.saved} card{summary.saved === 1 ? "" : "s"} to
              decks/{summary.deckId}
              {summary.failed > 0 && (
                <span className="text-danger">
                  {" "}
                  · {summary.failed} card{summary.failed === 1 ? "" : "s"} failed
                  and {summary.failed === 1 ? "was" : "were"} not saved
                </span>
              )}
            </>
          ) : plan ? (
            `${built} of ${rows.length} written · cards are saved as they pass`
          ) : (
            "Cards are saved to disk as they pass their checks"
          )}
        </p>
      </div>
    </WritingDesk>
  );
}
