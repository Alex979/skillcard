import { useCallback, useEffect, useState } from "react";
import type { DeckSummary, QueueItem, QueueMode } from "../shared/types";
import { getCard, getDecks, getQueue, resetDeck } from "./api";
import { GeneratePanel } from "./GeneratePanel";
import { NewDeckPanel } from "./NewDeckPanel";
import { ReviewSession } from "./ReviewSession";

type View =
  | { kind: "decks" }
  | { kind: "session"; title: string; mode: QueueMode; items: QueueItem[] };

/** Which generation flow is open, if any (SPEC §6). */
type Generating = { kind: "card"; deckId: string } | { kind: "deck" } | null;

/** Cards that can ever be queued — `adhoc` is launch-only (SPEC §4). */
const practicable = (deck: DeckSummary) =>
  deck.cards.filter((c) => c.meta.scheduling !== "adhoc").length;

export function App() {
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  const [view, setView] = useState<View>({ kind: "decks" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [generating, setGenerating] = useState<Generating>(null);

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

  const startDeck = async (deck: DeckSummary, mode: QueueMode) => {
    setBusy(deck.id);
    try {
      const { items } = await getQueue(deck.id, mode);
      if (items.length === 0) {
        setError(
          mode === "practice"
            ? `“${deck.id}” has no practicable cards.`
            : `Nothing is due in “${deck.id}”.`,
        );
        return;
      }
      setView({ kind: "session", title: deck.id, mode, items });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const startCard = async (id: string, title: string) => {
    try {
      const item = await getCard(id);
      setView({ kind: "session", title, mode: "practice", items: [item] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onReset = async (deck: DeckSummary) => {
    const ok = window.confirm(
      `Reset progress for “${deck.id}”?\n\n` +
        `This deletes the review history and scheduling state for all ` +
        `${deck.cardCount} card(s) in this deck. Card files are untouched.`,
    );
    if (!ok) return;
    setBusy(deck.id);
    try {
      await resetDeck(deck.id);
      setError(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const exitSession = () => {
    setView({ kind: "decks" });
    load();
  };

  // The review screen is its own full-height layout: the card is a full widget
  // (editor, playground, …) and should get as much of the viewport as possible.
  if (view.kind === "session") {
    return (
      <main className="mx-auto flex h-dvh w-full max-w-[1600px] flex-col px-3 py-3 sm:px-5 sm:py-4">
        <ReviewSession
          title={view.title}
          mode={view.mode}
          items={view.items}
          onExit={exitSession}
        />
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pt-8 pb-16 sm:px-6 lg:pt-12">
      <header className="mb-6 flex flex-wrap items-baseline gap-x-3 gap-y-1 sm:mb-8">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[26px]">
          Skillcard
        </h1>
        <span className="text-sm text-muted">
          Interactive cards, spaced repetition
        </span>
        <button
          className="btn btn-sm ml-auto"
          onClick={() => setGenerating({ kind: "deck" })}
        >
          New deck…
        </button>
      </header>

      {generating?.kind === "deck" && (
        <NewDeckPanel onClose={() => setGenerating(null)} onBuilt={load} />
      )}
      {generating?.kind === "card" && (
        <GeneratePanel
          deckId={generating.deckId}
          onClose={() => setGenerating(null)}
          onSaved={() => {
            setGenerating(null);
            load();
          }}
        />
      )}

      <div className="flex flex-col gap-3">
        {error && (
          <div className="banner">
            <span>{error}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {scanErrors.length > 0 && (
          <div className="banner block">
            <strong>Some cards were skipped:</strong>
            <ul className="mt-1.5 list-disc pl-5">
              {scanErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}

        {decks === null && <p className="text-muted">Loading…</p>}
        {decks?.length === 0 && (
          <p className="text-muted">
            No decks found. Add one under{" "}
            <code className="font-mono text-[13px]">
              decks/&lt;deck&gt;/cards/
            </code>
            .
          </p>
        )}
      </div>

      <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] items-start gap-4 sm:gap-5">
        {decks?.map((deck) => {
          const adhoc = deck.cards.filter((c) => c.meta.scheduling === "adhoc");
          const canPractice = practicable(deck) > 0;
          const pending = busy === deck.id;

          return (
            <section className="panel flex flex-col gap-4" key={deck.id}>
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="truncate text-lg font-semibold">{deck.id}</h2>
                <span className="shrink-0 text-sm text-muted">
                  {deck.cardCount} card{deck.cardCount === 1 ? "" : "s"} ·{" "}
                  {deck.dueCount} due
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  className="btn btn-primary grow"
                  disabled={deck.dueCount === 0 || pending}
                  onClick={() => startDeck(deck, "review")}
                >
                  {deck.dueCount === 0 ? "Nothing due" : `Review ${deck.dueCount}`}
                </button>
                <button
                  className="btn"
                  disabled={!canPractice || pending}
                  onClick={() => startDeck(deck, "practice")}
                  title="Run through every card, ignoring due dates"
                >
                  Practice
                </button>
              </div>

              <ul className="flex flex-col gap-2">
                {deck.cards.map((card) => (
                  <li
                    className="flex items-center gap-2 rounded-lg bg-surface-alt px-2.5 py-2"
                    key={card.id}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {card.meta.title}
                    </span>
                    <span className="tag">{card.meta.archetype ?? "custom"}</span>
                    <span className="hidden shrink-0 text-[13px] text-muted sm:inline">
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
                <div className="flex flex-col items-start gap-2">
                  <h3 className="text-[13px] font-semibold text-muted">
                    On demand
                  </h3>
                  {adhoc.map((card) => (
                    <button
                      className="btn btn-sm max-w-full"
                      key={card.id}
                      onClick={() => startCard(card.id, card.meta.title)}
                    >
                      <span className="truncate">
                        Launch “{card.meta.title}”
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-auto flex items-center gap-2 border-t border-border pt-3">
                <button
                  className="btn btn-sm"
                  onClick={() => setGenerating({ kind: "card", deckId: deck.id })}
                >
                  New card…
                </button>
                <button
                  className="btn btn-sm btn-ghost ml-auto text-muted"
                  disabled={pending}
                  onClick={() => onReset(deck)}
                >
                  Reset progress
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </main>
  );
}
