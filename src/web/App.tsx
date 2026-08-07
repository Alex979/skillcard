import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { DeckSummary, QueueItem, QueueMode } from "../shared/types";
import { getCard, getDecks, getQueue, resetDeck } from "./api";
import { ConfirmDialog } from "./ConfirmDialog";
import { Library } from "./Library";
import { Masthead } from "./Masthead";
import { ReviewSession } from "./ReviewSession";
import { formatRoute, LIBRARY, navigate, useRoute, type Route } from "./router";
import { WriteCard } from "./WriteCard";
import { WriteDeck } from "./WriteDeck";

/**
 * Which screen is up is the {@link Route} — a hash entry, so the browser's back
 * button walks back through the app instead of leaving it (see `router.ts`).
 * Generation is a view rather than an overlay (docs/design.md §6.4): it is the
 * only thing the user is doing while it runs, and it lasts minutes.
 *
 * Everything renders inside one `.app-frame`: the app is a folio on a darker
 * desk, and the frame is what makes the three surfaces (desk → frame → sheet)
 * read as three.
 */

/** A loaded queue, and the route it was loaded for. */
interface Session {
  /** The route this queue was fetched for; anything else must be re-fetched. */
  key: string;
  title: string;
  mode: QueueMode;
  items: QueueItem[];
  /** Absent when the session is one card launched on its own. */
  deckId?: string;
  nextDue?: string;
}

/** Why a queue came back empty, in the deck's own terms. */
function emptyQueueNote(mode: QueueMode, title: string): string {
  return mode === "practice"
    ? `“${title}” has no practicable cards.`
    : `Nothing is due in “${title}”.`;
}

export function App() {
  const route = useRoute();
  const routeKey = formatRoute(route);

  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  /** The deck list itself could not be read. Cleared by the next good read. */
  const [deckError, setDeckError] = useState<string | null>(null);
  /** An action failed: starting a session, resetting, restoring a route. */
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  /** The deck whose progress is one confirmation away from being wiped. */
  const [resetting, setResetting] = useState<DeckSummary | null>(null);

  const load = useCallback(() => {
    getDecks()
      .then(({ decks, errors }) => {
        setDecks(decks);
        setScanErrors(errors ?? []);
        setDeckError(null);
      })
      .catch((err: Error) => setDeckError(err.message));
  }, []);

  /**
   * The deck list backs every screen (titles, next-due), and every arrival at
   * the library should show fresh figures — including an arrival by the back
   * button. A deep link straight into a session or the writing desk loads it
   * once anyway, because those screens still need the deck's own name.
   */
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (route.kind !== "library" && loadedOnce.current) return;
    loadedOnce.current = true;
    load();
  }, [route, load]);

  /**
   * A confirmation belongs to the screen it was opened on. The reset question
   * only renders in the library branch, so leaving with one up used to park it
   * in state and re-raise it, unasked, on the next visit.
   */
  useEffect(() => {
    if (route.kind !== "library") setResetting(null);
  }, [route]);

  /**
   * A screen change replaces everything under the masthead, and the control
   * that was pressed goes with it — leaving focus on `<body>`, so the next Tab
   * starts at the top of the document and a screen reader is told nothing
   * happened. The frame takes focus instead, but only when it was genuinely
   * dropped: the writing desk focuses its own first field on arrival, and that
   * is a better answer than this one.
   */
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) frame.current?.focus();
  }, [routeKey]);

  /**
   * Put a session behind a session route that has none — a reload, a deep link,
   * or a forward button back into one. The queue is re-fetched rather than
   * restored: the position is gone, and a fresh queue of what is due *now* is
   * the honest answer. Sessions opened by pressing a button arrive here already
   * loaded (`key` matches) and are left alone.
   */
  useEffect(() => {
    if (route.kind !== "session" && route.kind !== "card") {
      setSession(null);
      return;
    }
    if (session?.key === routeKey) return;
    // The deck's title and next-due live in the deck list, not the queue — so
    // wait for it, unless it is not coming, in which case the id will do.
    if (decks === null && !deckError) return;

    let cancelled = false;
    void (async () => {
      try {
        if (route.kind === "card") {
          const item = await getCard(route.cardId);
          if (cancelled) return;
          setSession({
            key: routeKey,
            title: item.meta.title,
            mode: "practice",
            items: [item],
          });
          return;
        }
        const deck = decks?.find((d) => d.id === route.deckId);
        const title = deck?.title ?? route.deckId;
        const { items } = await getQueue(route.deckId, route.mode);
        if (cancelled) return;
        if (items.length === 0) {
          throw new Error(emptyQueueNote(route.mode, title));
        }
        setSession({
          key: routeKey,
          title,
          mode: route.mode,
          items,
          deckId: route.deckId,
          ...(deck?.nextDue ? { nextDue: deck.nextDue } : {}),
        });
      } catch (err) {
        if (cancelled) return;
        setError((err as Error).message);
        navigate(LIBRARY, { replace: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [route, routeKey, session, decks, deckError]);

  /**
   * The writing desk needs its deck to exist — the id comes from a hash, which
   * anyone can mistype. Nothing is generated for a deck that is not there.
   */
  useEffect(() => {
    if (route.kind !== "write-card" || decks === null) return;
    if (decks.some((deck) => deck.id === route.deckId)) return;
    setError(`There is no deck called “${route.deckId}”.`);
    navigate(LIBRARY, { replace: true });
  }, [route, decks]);

  const startDeck = async (deck: DeckSummary, mode: QueueMode) => {
    setBusy(deck.id);
    try {
      const { items } = await getQueue(deck.id, mode);
      if (items.length === 0) {
        setError(emptyQueueNote(mode, deck.title));
        return;
      }
      const target: Route = { kind: "session", deckId: deck.id, mode };
      setError(null);
      setSession({
        key: formatRoute(target),
        title: deck.title,
        mode,
        items,
        deckId: deck.id,
        ...(deck.nextDue ? { nextDue: deck.nextDue } : {}),
      });
      navigate(target);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  /**
   * Open one card on its own, as a free-roam practice session (SPEC §5). Works
   * for every scheduling class — `adhoc` cards have no other entry point, and
   * `srs`/`interval` cards can be revisited this way without the visit
   * disturbing their schedule.
   */
  const startCard = async (deckId: string, cardId: string, title: string) => {
    try {
      const item = await getCard(cardId);
      const target: Route = { kind: "card", deckId, cardId };
      setError(null);
      setSession({
        key: formatRoute(target),
        title,
        mode: "practice",
        items: [item],
      });
      navigate(target);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onReset = async (deck: DeckSummary) => {
    setResetting(null);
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

  /** Back to the desk. The route change is what reloads the deck list. */
  const backToLibrary = () => navigate(LIBRARY);

  let view: ReactNode;

  if (route.kind === "session" || route.kind === "card") {
    // The session is its own full-height layout: the card is a full widget
    // (editor, playground, …) and should get as much of the frame as possible,
    // so `<main>` takes whatever height the frame has left. The masthead stays
    // (design brief §5.1 — it condenses to wordmark + theme, no actions).
    view = (
      <>
        <Masthead />
        <main className="flex min-h-0 flex-1 flex-col px-3 py-3 sm:px-5 sm:py-4">
          {session ? (
            <ReviewSession
              key={session.key}
              title={session.title}
              mode={session.mode}
              items={session.items}
              {...(session.deckId ? { deckId: session.deckId } : {})}
              {...(session.nextDue ? { nextDue: session.nextDue } : {})}
              onExit={backToLibrary}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <p className="display-em text-muted text-[17px]">
                Opening the session…
              </p>
            </div>
          )}
        </main>
      </>
    );
  } else if (route.kind === "write-card") {
    // The writing desk brings its own masthead and measure (docs/design.md §6.4).
    const deck = decks?.find((d) => d.id === route.deckId);
    view = (
      <WriteCard
        deckId={route.deckId}
        deckTitle={deck?.title ?? route.deckId}
        onExit={backToLibrary}
        onSaved={backToLibrary}
      />
    );
  } else if (route.kind === "write-deck") {
    view = <WriteDeck onExit={backToLibrary} onBuilt={load} />;
  } else {
    view = (
      <>
        <Masthead>
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => navigate({ kind: "write-deck" })}
          >
            <svg className="ico ico-sm" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 4.5v11M4.5 10h11" />
            </svg>
            New deck
          </button>
        </Masthead>

        <main className="mx-auto w-full max-w-6xl px-4 pt-8 pb-16 sm:px-6 lg:pt-10">
          {resetting && (
            <ConfirmDialog
              title="Reset progress?"
              confirmLabel="Reset progress"
              onCancel={() => setResetting(null)}
              onConfirm={() => void onReset(resetting)}
              body={
                <>
                  This deletes the review history and scheduling state for all{" "}
                  {resetting.cardCount} card
                  {resetting.cardCount === 1 ? "" : "s"} in{" "}
                  <span className="text-fg">“{resetting.title}”</span>. The card
                  files themselves are untouched.
                </>
              }
            />
          )}

          <Library
            decks={decks}
            scanErrors={scanErrors}
            error={error}
            onDismissError={() => setError(null)}
            deckError={deckError}
            onRetry={load}
            busy={busy}
            onNewDeck={() => navigate({ kind: "write-deck" })}
            onNewCard={(deckId) => navigate({ kind: "write-card", deckId })}
            onStart={(deck, mode) => void startDeck(deck, mode)}
            onLaunchCard={(deckId, cardId, title) =>
              void startCard(deckId, cardId, title)
            }
            onReset={setResetting}
          />
        </main>
      </>
    );
  }

  return (
    <div className="app-frame" ref={frame} tabIndex={-1}>
      {view}
    </div>
  );
}
