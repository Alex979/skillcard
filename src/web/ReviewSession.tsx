import { useCallback, useMemo, useState } from "react";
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

export function ReviewSession({ title, items, mode = "review", onExit }: Props) {
  // NB: not crypto.randomUUID() — that throws outside a secure context, which
  // blanked the whole app when opened over plain HTTP on the LAN. See uid.ts.
  const sessionId = useMemo(() => uid("s_"), []);
  const theme = useMemo(() => readCardTheme(), []);
  const [index, setIndex] = useState(0);
  const [startedAt, setStartedAt] = useState(() => new Date().toISOString());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reviewed, setReviewed] = useState(0);

  const card = items[index];
  const seed = useMemo(
    () => randomSeed(),
    // A fresh seed per card mount drives per-session randomization (SPEC §2.1).
    [index, sessionId],
  );

  const advance = useCallback(() => {
    setError(null);
    setStartedAt(new Date().toISOString());
    setIndex((i) => i + 1);
  }, []);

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
        });
        setReviewed((n) => n + 1);
        advance();
      } catch (err) {
        setError(`Could not save this review: ${(err as Error).message}`);
      } finally {
        setSaving(false);
      }
    },
    [card, sessionId, startedAt, advance],
  );

  const onError = useCallback((message: string) => setError(message), []);

  if (!card) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="panel flex w-full max-w-sm flex-col items-center gap-3 text-center">
          <h2 className="text-xl font-semibold">All done</h2>
          <p className="text-muted">
            {reviewed === 0
              ? "Nothing was reviewed in this session."
              : `${reviewed} card${reviewed === 1 ? "" : "s"} reviewed.`}
          </p>
          <button className="btn btn-primary" onClick={onExit}>
            Back to decks
          </button>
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

        {mode === "practice" && <span className="tag">practice</span>}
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
        key={card.id}
        meta={card.meta}
        html={card.html}
        sessionId={sessionId}
        seed={seed}
        theme={theme}
        onComplete={onComplete}
        onError={onError}
      />

      <div className="h-4 shrink-0 text-[13px] text-muted">
        {saving ? "Saving…" : ""}
      </div>
    </div>
  );
}
