import type { DeckSummary } from "../shared/types";
import { archetypeTag, dueNote } from "./deckView";

/** Phosphor-thin proportions: 20-unit box, 1.25 stroke (see `.ico`). */
const SPARKLE =
  "m10 3.4 1.7 4.5 4.5 1.7-4.5 1.7L10 15.8l-1.7-4.5-4.5-1.7 4.5-1.7z";

interface Props {
  deck: DeckSummary;
  /** Something deck-wide is in flight; destructive actions wait for it. */
  busy: boolean;
  onLaunchCard: (cardId: string, title: string) => void;
  onNewCard: () => void;
  onReset: () => void;
}

/**
 * A deck's cards, inline (docs/design.md §6.1). Every card is launchable on its
 * own in practice mode — not just the `adhoc` ones (SPEC §5) — so the whole row
 * is the control, with the due marginalia right-aligned as the margin note it
 * is.
 */
export function CardList({
  deck,
  busy,
  onLaunchCard,
  onNewCard,
  onReset,
}: Props) {
  const now = Date.now();

  return (
    <div className="border-border mt-5 border-t pt-2">
      {deck.cards.length === 0 && (
        <p className="text-muted px-3 py-2 text-[13.5px]">
          No cards yet — write the first one.
        </p>
      )}

      {deck.cards.map((card) => {
        const due = dueNote(card, now);
        return (
          <button
            key={card.id}
            className="dl-row"
            onClick={() => onLaunchCard(card.id, card.meta.title)}
            title={`Practice “${card.meta.title}” on its own`}
          >
            <span className="dl-title">{card.meta.title}</span>
            <span className="tag">{archetypeTag(card.meta.archetype)}</span>
            <span className={`dl-due${due.due ? " dl-due-now" : ""}`}>
              {due.text}
            </span>
          </button>
        );
      })}

      <div className="border-border mt-2 flex items-center gap-2 border-t pt-2">
        <button className="btn btn-quiet btn-sm" onClick={onNewCard}>
          <svg className="ico ico-sm" viewBox="0 0 20 20" aria-hidden="true">
            <path d={SPARKLE} />
          </svg>
          New card
        </button>
        <button
          className="btn btn-risk btn-sm ml-auto"
          disabled={busy}
          onClick={onReset}
        >
          Reset progress
        </button>
      </div>
    </div>
  );
}
