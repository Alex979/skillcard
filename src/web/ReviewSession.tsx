import { useCallback, useMemo, useState } from "react";
import type { Outcome, QueueItem } from "../shared/types";
import { postReview } from "./api";
import { CardFrame } from "./CardFrame";
import { CARD_THEME } from "./theme";

interface Props {
  title: string;
  items: QueueItem[];
  onExit: () => void;
}

export function ReviewSession({ title, items, onExit }: Props) {
  const sessionId = useMemo(() => crypto.randomUUID(), []);
  const [index, setIndex] = useState(0);
  const [startedAt, setStartedAt] = useState(() => new Date().toISOString());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reviewed, setReviewed] = useState(0);

  const card = items[index];
  const seed = useMemo(
    () => Math.floor(Math.random() * 2 ** 31),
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
      <div className="panel done">
        <h2>All done</h2>
        <p className="muted">
          {reviewed === 0
            ? "Nothing was due in this session."
            : `${reviewed} card${reviewed === 1 ? "" : "s"} reviewed.`}
        </p>
        <button className="btn primary" onClick={onExit}>
          Back to decks
        </button>
      </div>
    );
  }

  return (
    <div className="session">
      <header className="session-bar">
        <button className="btn ghost" onClick={onExit}>
          ← Decks
        </button>
        <div className="session-meta">
          <strong>{title}</strong>
          <span className="muted">
            {index + 1} / {items.length} · {card.meta.title}
          </span>
        </div>
        <span className="tag">{card.meta.scheduling}</span>
      </header>

      {error && (
        <div className="banner">
          <span>{error}</span>
          <button className="btn small" onClick={advance}>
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
        theme={CARD_THEME}
        onComplete={onComplete}
        onError={onError}
      />

      {saving && <div className="saving muted">Saving…</div>}
    </div>
  );
}
