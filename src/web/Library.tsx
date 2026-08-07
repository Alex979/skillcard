import { useState, type ReactNode } from "react";
import type { DeckSummary, QueueMode } from "../shared/types";
import { DeckCover } from "./DeckCover";
import { ShelfRow } from "./ShelfRow";

const PLUS = "M10 4.5v11M4.5 10h11";

interface Props {
  /** `null` while the first fetch is in flight. */
  decks: DeckSummary[] | null;
  /** Cards the registry could not read or compile — shown, never hidden. */
  scanErrors: string[];
  /** An action failed. Dismissible: the desk it happened on is still there. */
  error: string | null;
  onDismissError: () => void;
  /** The deck list itself could not be read — not dismissible, only retryable. */
  deckError: string | null;
  onRetry: () => void;
  /** The deck id something is currently in flight for, if any. */
  busy: string | null;
  onNewDeck: () => void;
  onNewCard: (deckId: string) => void;
  onStart: (deck: DeckSummary, mode: QueueMode) => void;
  /** The deck comes along because a single card is a route of its own. */
  onLaunchCard: (deckId: string, cardId: string, title: string) => void;
  onReset: (deck: DeckSummary) => void;
}

function SectionHead({ title, meta }: { title: string; meta?: ReactNode }) {
  return (
    <div className="sec-head">
      <h2 className="display-em text-[19px] whitespace-nowrap">{title}</h2>
      <span className="sec-head-rule" />
      {meta && <span className="sec-head-meta">{meta}</span>}
    </div>
  );
}

/**
 * The dashed tile that fills the odd slot in the cover grid — an empty state
 * that is also a standing invitation, so the desk never looks broken when it is
 * merely finished.
 */
function Invite({
  clear,
  onNewDeck,
}: {
  /** Nothing is on the desk at all, as opposed to "one more deck?". */
  clear: boolean;
  onNewDeck: () => void;
}) {
  return (
    <div className="invite">
      <p className="display-em text-muted max-w-[34ch] text-[17px] leading-[1.45]">
        {clear
          ? "Your desk is clear. Build a deck from something you want to learn."
          : "Build another deck from something you want to learn."}
      </p>
      <div className="mt-4">
        <button className="btn btn-ghost btn-sm" onClick={onNewDeck}>
          <svg className="ico ico-sm" viewBox="0 0 20 20" aria-hidden="true">
            <path d={PLUS} />
          </svg>
          New deck
        </button>
      </div>
    </div>
  );
}

/**
 * The library (docs/design.md §6.1): what is waiting for you on the desk, and
 * what is on the shelf behind it. A deck is on the desk exactly when it has
 * cards due; nothing else moves it there.
 */
export function Library({
  decks,
  scanErrors,
  error,
  onDismissError,
  deckError,
  onRetry,
  busy,
  onNewDeck,
  onNewCard,
  onStart,
  onLaunchCard,
  onReset,
}: Props) {
  /** Which decks have their card list open. Deliberately not persisted. */
  const [open, setOpen] = useState<Set<string>>(new Set());

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const desk = decks?.filter((d) => d.dueCount > 0) ?? [];
  const shelf = decks?.filter((d) => d.dueCount === 0) ?? [];
  const totalDue = desk.reduce((n, d) => n + d.dueCount, 0);

  /**
   * A refresh failed on top of a list we already have. That is a banner, not a
   * failure state: what is underneath is real, only a little old.
   */
  const staleList = deckError !== null && decks !== null;

  return (
    <div className="flex flex-col gap-6">
      {(error || staleList || scanErrors.length > 0) && (
        <div className="flex flex-col gap-3">
          {error && (
            <div className="banner">
              <span>{error}</span>
              <button className="btn btn-sm btn-ghost" onClick={onDismissError}>
                Dismiss
              </button>
            </div>
          )}
          {staleList && (
            <div className="banner">
              <span>{deckError}</span>
              <button className="btn btn-sm btn-ghost" onClick={onRetry}>
                Try again
              </button>
            </div>
          )}
          {scanErrors.length > 0 && (
            <div className="banner block">
              <strong className="font-medium">Some cards were skipped:</strong>
              <ul className="mt-1.5 list-disc pl-5">
                {scanErrors.map((e) => (
                  <li key={e} className="u-mono text-[12.5px]">
                    {e}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {decks === null ? (
        deckError ? (
          // Nothing to lay out and no prospect of any: "Loading…" here was a
          // spinner that never stopped.
          <div className="flex flex-col items-start gap-3 py-6">
            <p className="display-em text-[17px]">The desk could not be read.</p>
            <p className="text-muted max-w-[56ch] text-[13.5px] leading-relaxed">
              {deckError}
            </p>
            <button className="btn btn-sm mt-1" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : (
          <p className="text-muted">Loading…</p>
        )
      ) : (
        <>
          <section>
            <SectionHead
              title="On your desk"
              meta={totalDue > 0 ? `${totalDue} due` : undefined}
            />
            <div className="grid items-start gap-5 sm:grid-cols-2">
              {desk.map((deck) => (
                <DeckCover
                  key={deck.id}
                  deck={deck}
                  expanded={open.has(deck.id)}
                  busy={busy === deck.id}
                  onToggle={() => toggle(deck.id)}
                  onStart={(mode) => onStart(deck, mode)}
                  onLaunchCard={(cardId, title) =>
                    onLaunchCard(deck.id, cardId, title)
                  }
                  onNewCard={() => onNewCard(deck.id)}
                  onReset={() => onReset(deck)}
                />
              ))}
              <Invite clear={desk.length === 0} onNewDeck={onNewDeck} />
            </div>
            {decks.length === 0 && (
              <p className="text-muted mt-4 text-[13px]">
                Hand-written decks live under{" "}
                <code className="u-mono text-[12.5px]">
                  decks/&lt;deck&gt;/cards/
                </code>
                .
              </p>
            )}
          </section>

          {shelf.length > 0 && (
            <section className="mt-6">
              <SectionHead
                title="Shelf"
                meta={`${shelf.length} deck${shelf.length === 1 ? "" : "s"}`}
              />
              <div>
                {shelf.map((deck) => (
                  <ShelfRow
                    key={deck.id}
                    deck={deck}
                    expanded={open.has(deck.id)}
                    busy={busy === deck.id}
                    onToggle={() => toggle(deck.id)}
                    onPractice={() => onStart(deck, "practice")}
                    onLaunchCard={(cardId, title) =>
                      onLaunchCard(deck.id, cardId, title)
                    }
                    onNewCard={() => onNewCard(deck.id)}
                    onReset={() => onReset(deck)}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
