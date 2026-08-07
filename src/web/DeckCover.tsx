import type { DeckSummary, QueueMode } from "../shared/types";
import { CardList } from "./CardList";
import { DeckMark } from "./DeckMark";
import { plural, practicable } from "./deckView";

const CHEVRON = "m6.5 8.5 3.5 3.5 3.5-3.5";

interface Props {
  deck: DeckSummary;
  expanded: boolean;
  busy: boolean;
  onToggle: () => void;
  onStart: (mode: QueueMode) => void;
  onLaunchCard: (cardId: string, title: string) => void;
  onNewCard: () => void;
  onReset: () => void;
}

/**
 * A deck with work waiting: a notebook cover on the desk (docs/design.md §6.1).
 *
 * The botanical mark is anchored past the top-right corner and cropped by the
 * sheet — the cover is `overflow: hidden`, which is what makes the plate read as
 * printed onto the stock rather than placed on it.
 */
export function DeckCover({
  deck,
  expanded,
  busy,
  onToggle,
  onStart,
  onLaunchCard,
  onNewCard,
  onReset,
}: Props) {
  const canPractice = practicable(deck) > 0;
  // A deck id is whatever the folder is called; the encoding is what makes it
  // usable as an id attribute.
  const listId = `cards-${encodeURIComponent(deck.id)}`;

  return (
    <article className="panel cover">
      <div className="mark mark-cover" aria-hidden="true">
        <DeckMark deckId={deck.id} />
      </div>

      <div className="relative pr-[88px]">
        <h3 className="cover-title">{deck.title}</h3>
        <p className="cover-meta mt-[7px]">
          {plural(deck.cardCount, "card")}
          {deck.dueCount > 0 && (
            <>
              {" · "}
              <b>{deck.dueCount} due</b>
            </>
          )}
        </p>
        {deck.description && (
          <p className="text-muted mt-2 line-clamp-2 text-[13px] leading-snug">
            {deck.description}
          </p>
        )}
      </div>

      <div className="relative mt-5 flex items-center gap-2">
        <button
          className="btn btn-primary"
          disabled={deck.dueCount === 0 || busy}
          onClick={() => onStart("review")}
        >
          {deck.dueCount === 0 ? "Nothing due" : `Review ${deck.dueCount}`}
        </button>
        <button
          className="btn btn-quiet"
          disabled={!canPractice || busy}
          onClick={() => onStart("practice")}
          title="Run through every card, ignoring due dates"
        >
          Practice
        </button>
        <button
          className={`btn btn-icon caret ml-auto${expanded ? " caret-open" : ""}`}
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={expanded ? "Hide cards" : "Show cards"}
        >
          <svg className="ico" viewBox="0 0 20 20" aria-hidden="true">
            <path d={CHEVRON} />
          </svg>
        </button>
      </div>

      {expanded && (
        <div className="relative" id={listId}>
          <CardList
            deck={deck}
            busy={busy}
            onLaunchCard={onLaunchCard}
            onNewCard={onNewCard}
            onReset={onReset}
          />
        </div>
      )}
    </article>
  );
}
