import { useCallback, useMemo, useRef, useState } from "react";
import type { Outcome, QueueItem, QueueMode } from "../shared/types";
import { postReview } from "./api";
import { CardFrame } from "./CardFrame";
import { readCardTheme } from "./theme";
import { randomSeed, uid } from "./uid";

interface Props {
  title: string;
  items: QueueItem[];
  mode?: QueueMode;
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
 */
export function ReviewSession({ title, items, mode = "review", onExit }: Props) {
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

  if (!card) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="panel flex w-full max-w-sm flex-col items-center gap-3 text-center">
          <h2 className="text-xl font-semibold">All done</h2>
          <p className="text-muted">
            {reviewed === 0
              ? practice
                ? "Nothing was completed in this practice session."
                : "Nothing was reviewed in this session."
              : `${reviewed} card${reviewed === 1 ? "" : "s"} ${
                  practice ? "practiced" : "reviewed"
                }.`}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {practice && items.length > 0 && (
              <button className="btn" onClick={goBack}>
                ← Back to cards
              </button>
            )}
            <button className="btn btn-primary" onClick={onExit}>
              Back to decks
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <header className="flex items-center gap-3">
        <button className="btn btn-sm btn-ghost shrink-0" onClick={onExit}>
          ← Decks
        </button>

        <div className="flex min-w-0 flex-1 flex-col leading-tight">
          <strong className="truncate">{title}</strong>
          <span className="truncate text-[13px] text-muted">
            {index + 1} / {items.length} · {card.meta.title}
          </span>
        </div>

        {practice && (
          <span className="tag" title="Nothing here changes your schedule">
            practice
          </span>
        )}
        <span className="tag hidden sm:inline-block">
          {card.meta.scheduling}
        </span>
      </header>

      {error && (
        <div className="banner">
          <span className="min-w-0">{error}</span>
          <button className="btn btn-sm shrink-0" onClick={advance}>
            Skip card
          </button>
        </div>
      )}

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

      {/* Free-roam navigation (SPEC §5). Review mode deliberately has none: the
          card has to be completed to move on. */}
      <div className="flex h-8 shrink-0 items-center gap-2 text-[13px] text-muted">
        {practice && (
          <>
            <button
              className="btn btn-sm"
              disabled={index === 0}
              onClick={goBack}
              title="Previous card"
            >
              ← Back
            </button>
            <button
              className="btn btn-sm"
              onClick={advance}
              title="Move on without completing this card"
            >
              Skip →
            </button>
            {completed.has(card.id) && (
              <span className="hidden sm:inline">Completed earlier</span>
            )}
          </>
        )}
        <span className="ml-auto">{saving ? "Saving…" : ""}</span>
      </div>
    </div>
  );
}
