import { useCallback, useEffect, useState } from "react";
import type { DeckSummary, QueueItem } from "../shared/types";
import { getCard, getDecks, getQueue } from "./api";
import { ReviewSession } from "./ReviewSession";
import "./styles.css";

type View =
  | { kind: "decks" }
  | { kind: "session"; title: string; items: QueueItem[] };

export function App() {
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  const [view, setView] = useState<View>({ kind: "decks" });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    getDecks()
      .then(({ decks, errors }) => {
        setDecks(decks);
        setScanErrors(errors ?? []);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(load, [load]);

  const startDeck = async (deck: DeckSummary) => {
    try {
      const { items } = await getQueue(deck.id);
      setView({ kind: "session", title: deck.id, items });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const startCard = async (id: string, title: string) => {
    try {
      const item = await getCard(id);
      setView({ kind: "session", title, items: [item] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const exitSession = () => {
    setView({ kind: "decks" });
    load();
  };

  if (view.kind === "session") {
    return (
      <main className="app">
        <ReviewSession
          title={view.title}
          items={view.items}
          onExit={exitSession}
        />
      </main>
    );
  }

  return (
    <main className="app">
      <header className="app-bar">
        <h1>Skillcard</h1>
        <span className="muted">Interactive cards, spaced repetition</span>
      </header>

      {error && <div className="banner">{error}</div>}
      {scanErrors.length > 0 && (
        <div className="banner">
          <div>
            <strong>Some cards were skipped:</strong>
            <ul>
              {scanErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {decks === null && <p className="muted">Loading…</p>}
      {decks?.length === 0 && (
        <p className="muted">
          No decks found. Add one under <code>decks/&lt;deck&gt;/cards/</code>.
        </p>
      )}

      <div className="deck-grid">
        {decks?.map((deck) => {
          const adhoc = deck.cards.filter((c) => c.meta.scheduling === "adhoc");
          return (
            <section className="panel deck" key={deck.id}>
              <div className="deck-head">
                <h2>{deck.id}</h2>
                <span className="muted">
                  {deck.cardCount} card{deck.cardCount === 1 ? "" : "s"} ·{" "}
                  {deck.dueCount} due
                </span>
              </div>

              <button
                className="btn primary"
                disabled={deck.dueCount === 0}
                onClick={() => startDeck(deck)}
              >
                {deck.dueCount === 0 ? "Nothing due" : `Review ${deck.dueCount}`}
              </button>

              <ul className="card-list">
                {deck.cards.map((card) => (
                  <li key={card.id}>
                    <span className="card-title">{card.meta.title}</span>
                    <span className="tag">{card.meta.archetype ?? "custom"}</span>
                    <span className="muted small">
                      {card.meta.scheduling === "adhoc"
                        ? "on demand"
                        : card.due
                          ? "due now"
                          : `due ${new Date(card.dueAt!).toLocaleString()}`}
                    </span>
                  </li>
                ))}
              </ul>

              {adhoc.length > 0 && (
                <div className="adhoc">
                  <h3>On demand</h3>
                  {adhoc.map((card) => (
                    <button
                      className="btn small"
                      key={card.id}
                      onClick={() => startCard(card.id, card.meta.title)}
                    >
                      Launch “{card.meta.title}”
                    </button>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </main>
  );
}
