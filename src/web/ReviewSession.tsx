import { useCallback, useMemo, useRef, useState } from "react";
import type { Outcome, QueueItem, QueueMode } from "../shared/types";
import { postReview } from "./api";
import { CardFrame } from "./CardFrame";
import { DeckMark } from "./DeckMark";
import { nextDueWord } from "./deckView";
import { readCardTheme } from "./theme";
import { randomSeed, uid } from "../shared/uid";

/** Phosphor-thin proportions, 20-unit box (see `.ico`). */
const ARROW_LEFT = "M11 5.5 6.5 10l4.5 4.5M6.6 10H15";
const ARROW_RIGHT = "M9 5.5 13.5 10 9 14.5M13.4 10H5";

function Icon({ d }: { d: string }) {
  return (
    <svg className="ico ico-sm" viewBox="0 0 20 20" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

interface Props {
  title: string;
  items: QueueItem[];
  mode?: QueueMode;
  /** The deck this queue came from, when it came from one — draws its mark. */
  deckId?: string;
  /** The deck's next due time as the library knew it when the session opened. */
  nextDue?: string;
  onExit: () => void;
}

/**
 * One card session over a queue (SPEC §5).
 *
 * `review` is the committed path: the card completes, the review is logged, the
 * scheduler advances, and the session moves on — the only way past a card is
 * through it.
 *
 * `practice` is free-roam: the host adds Back / Skip so the user can move
 * through the queue in either direction without completing anything, and any
 * completion that does happen is logged with `practice: true`, which leaves
 * scheduler state untouched. Cards are identical in both modes — they are never
 * told which one they are in, so the §3 contract is unaffected.
 *
 * The chrome is deliberately thin (docs/design.md §6.2): the masthead does not
 * follow you in here, so a whisper header, a 2px ink progress rule and the
 * sheet itself are the whole of it.
 */
export function ReviewSession({
  title,
  items,
  mode = "review",
  deckId,
  nextDue,
  onExit,
}: Props) {
  const practice = mode === "practice";
  // NB: not crypto.randomUUID() — that throws outside a secure context, which
  // blanked the whole app when opened over plain HTTP on the LAN. See uid.ts.
  const sessionId = useMemo(() => uid("s_"), []);
  const theme = useMemo(() => readCardTheme(), []);
  const [index, setIndex] = useState(0);
  const [startedAt, setStartedAt] = useState(() => new Date().toISOString());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reviewed, setReviewed] = useState(0);
  const [completed, setCompleted] = useState<Set<string>>(() => new Set());

  const card = items[index];

  // One seed per queue position, minted on first visit and kept: navigating
  // back to a randomized card in practice should show the card you left, not a
  // freshly rerolled one.
  const seeds = useRef(new Map<number, number>());
  const seed = useMemo(() => {
    const existing = seeds.current.get(index);
    if (existing !== undefined) return existing;
    const fresh = randomSeed();
    seeds.current.set(index, fresh);
    return fresh;
  }, [index, sessionId]);

  /** Move to a queue position; `items.length` is the end-of-session screen. */
  const goTo = useCallback(
    (target: number) => {
      const clamped = Math.max(0, Math.min(items.length, target));
      setError(null);
      setStartedAt(new Date().toISOString());
      setIndex(clamped);
    },
    [items.length],
  );

  const advance = useCallback(() => goTo(index + 1), [goTo, index]);
  const goBack = useCallback(() => goTo(index - 1), [goTo, index]);

  const onComplete = useCallback(
    async (outcome: Outcome | undefined) => {
      if (!card) return;
      setSaving(true);
      try {
        await postReview({
          cardId: card.id,
          sessionId,
          startedAt,
          completedAt: new Date().toISOString(),
          outcome,
          practice,
        });
        setReviewed((n) => n + 1);
        setCompleted((prev) => new Set(prev).add(card.id));
        advance();
      } catch (err) {
        setError(`Could not save this review: ${(err as Error).message}`);
      } finally {
        setSaving(false);
      }
    },
    [card, sessionId, startedAt, practice, advance],
  );

  const onError = useCallback((message: string) => setError(message), []);

  /**
   * Why this card cannot be rendered at all, if it cannot.
   *
   * `/api/queue` sets `error` on any item whose body failed to load, and an item
   * without a body always carries one. Without this the queue served a card with
   * no `html`/`js`, the frame rendered nothing, and — in review mode, which has
   * no Back/Skip — the session dead-ended there.
   */
  const bodyProblem = useMemo(() => {
    if (!card) return null;
    if (card.error && card.error.trim().length > 0) return card.error;
    const hasBody = card.meta.format === "react" ? !!card.js : !!card.html;
    if (!hasBody) {
      return "The server did not send a body for this card, so there is nothing to render.";
    }
    return null;
  }, [card]);

  if (!card) {
    /**
     * The deck's own next-due time, but only while it is still true. A review
     * session just rescheduled everything it touched, so the figure the library
     * handed us on the way in is stale the moment anything is logged — and a
     * confidently wrong "next due tomorrow" is worse than no line at all.
     */
    const when =
      nextDue && (practice || reviewed === 0) ? nextDueWord(nextDue) : null;

    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="panel w-full max-w-[620px] px-6 py-10 text-center sm:px-10 sm:py-12">
          {/* The deck's own plate, drawn moss-forward: a full stop, not a
              celebration (docs/design.md §6.3). */}
          {deckId && (
            <div
              className="mark mark-moss mx-auto mb-5 h-[110px] w-[96px]"
              aria-hidden="true"
            >
              <DeckMark deckId={deckId} />
            </div>
          )}
          <h2 className="done-title">Session complete</h2>
          <p className="done-meta mt-2.5">
            {reviewed === 0 ? (
              practice ? (
                "Nothing was completed in this practice session."
              ) : (
                "Nothing was reviewed in this session."
              )
            ) : (
              <>
                <span>{reviewed}</span> card{reviewed === 1 ? "" : "s"}{" "}
                {practice ? "practiced" : "reviewed"}
                {when && <> · next due {when}</>}
              </>
            )}
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-2">
            {practice && items.length > 0 && (
              <button className="btn" onClick={goBack}>
                <Icon d={ARROW_LEFT} />
                Back to cards
              </button>
            )}
            <button className="btn btn-primary" onClick={onExit}>
              Back to library
            </button>
          </div>
        </div>
      </div>
    );
  }

  const done = Math.min(index, items.length);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The whisper header — the session's entire chrome. */}
      <header className="flex items-center gap-3 pb-3">
        <span className="flex min-w-0 flex-1 justify-start">
          <button className="btn btn-quiet btn-sm shrink-0" onClick={onExit}>
            <Icon d={ARROW_LEFT} />
            Library
          </button>
        </span>

        <span className="flex min-w-0 flex-[2_2_0%] flex-col items-center leading-tight">
          <span className="flex min-w-0 max-w-full items-baseline gap-2">
            <span className="sess-deck">{title}</span>
            <span className="sess-count">
              · {index + 1} of {items.length}
            </span>
          </span>
          <span className="sess-card-title hidden max-w-full sm:block">
            {card.meta.title}
          </span>
        </span>

        <span className="flex min-w-0 flex-1 justify-end">
          {practice && (
            <span
              className="tag tag-ink"
              title="Nothing here changes your schedule"
            >
              Practice
            </span>
          )}
        </span>
      </header>

      {/* The 2px ink rule on the sheet's top shoulder. No numbers on it. */}
      <div
        className="sess-progress shrink-0"
        role="progressbar"
        aria-label="Session progress"
        aria-valuemin={0}
        aria-valuemax={items.length}
        aria-valuenow={done}
      >
        <div
          className="sess-progress-fill"
          style={{ width: `${(done / items.length) * 100}%` }}
        />
      </div>

      {error && (
        <div className="banner mt-4">
          <span className="min-w-0">{error}</span>
          <button className="btn btn-sm shrink-0" onClick={advance}>
            Skip card
          </button>
        </div>
      )}

      {bodyProblem ? (
        // A card that cannot render must still be escapable — including in
        // review mode, where there is otherwise no way past a card but through
        // it.
        <div className="card-frame mt-4 flex flex-col items-center justify-center gap-3 p-8 text-center">
          <strong className="display text-[20px] font-[560]">
            This card could not be loaded
          </strong>
          <p className="max-w-md text-[13.5px] text-muted">{bodyProblem}</p>
          <button className="btn btn-sm mt-1" onClick={advance}>
            Skip card
            <Icon d={ARROW_RIGHT} />
          </button>
        </div>
      ) : (
        <div className="card-sheet mt-4">
          <CardFrame
            key={`${index}:${card.id}`}
            meta={card.meta}
            // Exactly one of these is populated, by `card.meta.format`.
            html={card.html}
            js={card.js}
            sessionId={sessionId}
            seed={seed}
            theme={theme}
            onComplete={onComplete}
            onError={onError}
          />
        </div>
      )}

      {/* Free-roam navigation (SPEC §5). Review mode deliberately has none: the
          card has to be completed to move on. */}
      <div
        className={`mt-3 flex min-h-[34px] shrink-0 items-center gap-2 ${
          practice ? "border-border border-t pt-3" : ""
        }`}
      >
        {practice && (
          <>
            <button
              className="btn btn-quiet btn-sm"
              disabled={index === 0}
              onClick={goBack}
              title="Previous card"
            >
              <Icon d={ARROW_LEFT} />
              Back
            </button>
            <button
              className="btn btn-quiet btn-sm"
              onClick={advance}
              title="Move on without completing this card"
            >
              Skip
              <Icon d={ARROW_RIGHT} />
            </button>
            {completed.has(card.id) && (
              <span className="sess-foot-note hidden sm:inline">
                Completed earlier
              </span>
            )}
          </>
        )}
        <span className="sess-foot-note ml-auto">
          {saving
            ? "Saving…"
            : practice
              ? "Practice · nothing is scheduled"
              : ""}
        </span>
      </div>
    </div>
  );
}
