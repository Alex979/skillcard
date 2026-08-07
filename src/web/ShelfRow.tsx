import type { DeckSummary } from "../shared/types";
import { CardList } from "./CardList";
import { DeckMark } from "./DeckMark";
import { plural, practicable, shelfStatus } from "./deckView";

const CHEVRON = "m6.5 8.5 3.5 3.5 3.5-3.5";

interface Props {
  deck: DeckSummary;
  expanded: boolean;
  busy: boolean;
  onToggle: () => void;
  onPractice: () => void;
  onLaunchCard: (cardId: string, title: string) => void;
  onNewCard: () => void;
  onReset: () => void;
}

/**
 * A deck with nothing due: one line on the shelf (docs/design.md §6.1). Same
 * card list as a cover, opened from the same caret — a shelved deck is not a
 * lesser deck, it is just not asking for anything today.
 */
export function ShelfRow({
  deck,
  expanded,
  busy,
  onToggle,
  onPractice,
  onLaunchCard,
  onNewCard,
  onReset,
}: Props) {
  const canPractice = practicable(deck) > 0;
  // A deck id is whatever the folder is called; the encoding is what makes it
  // usable as an id attribute.
  const listId = `cards-${encodeURIComponent(deck.id)}`;

  return (
    <div className="shelf-item">
      <div className="shelf-row">
        <span className="mark mark-sm size-[30px] shrink-0" aria-hidden="true">
          <DeckMark deckId={deck.id} variant="shelf" />
        </span>
        <span className="shelf-title">{deck.title}</span>
        <span className="tag tag-bare hidden sm:inline-flex">
          {plural(deck.cardCount, "card")}
        </span>
        <span className="shelf-meta ml-auto hidden md:inline">
          {shelfStatus(deck)}
        </span>
        <span className="flex items-center gap-1">
          <button
            className="btn btn-quiet btn-sm"
            disabled={!canPractice || busy}
            onClick={onPractice}
            title="Run through every card, ignoring due dates"
          >
            Practice
          </button>
          <button
            className={`btn btn-icon caret${expanded ? " caret-open" : ""}`}
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={listId}
            aria-label={expanded ? "Hide cards" : "Show cards"}
          >
            <svg className="ico" viewBox="0 0 20 20" aria-hidden="true">
              <path d={CHEVRON} />
            </svg>
          </button>
        </span>
      </div>

      {expanded && (
        <div className="px-3 pb-3" id={listId}>
          <CardList
            deck={deck}
            busy={busy}
            onLaunchCard={onLaunchCard}
            onNewCard={onNewCard}
            onReset={onReset}
          />
        </div>
      )}
    </div>
  );
}
