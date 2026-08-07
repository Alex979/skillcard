import { useEffect, useRef, useState } from "react";
import type { QueueMode } from "../shared/types";

/**
 * The app's navigation, hand-rolled on `location.hash` (docs/design.md §10).
 *
 * There is no routing library and no server-side routing: the hash is an
 * internal mechanism for giving each screen a history entry, so the browser's
 * back button walks back through the app instead of leaving it. Nothing in the
 * UI links to a hash, and no screen is designed to be shared as a URL.
 *
 * The route table:
 *
 *   #/                              the library
 *   #/new-deck                      the writing desk, commissioning a deck
 *   #/deck/<id>/new-card            the writing desk, commissioning a card
 *   #/deck/<id>/review              a review session over the deck
 *   #/deck/<id>/practice            a practice session over the deck
 *   #/deck/<id>/practice/<cardId>   one card, practiced on its own
 *
 * Anything else is the library — a hash is user-editable, so an unreadable one
 * is a bad address rather than an error.
 *
 * Session routes name the deck and the mode, not the queue: a restored session
 * re-fetches, so it starts from the top with whatever is due *now*. Losing the
 * position is the honest outcome — the old queue no longer exists.
 */

export type Route =
  | { kind: "library" }
  | { kind: "write-deck" }
  | { kind: "write-card"; deckId: string }
  | { kind: "session"; deckId: string; mode: QueueMode }
  | { kind: "card"; deckId: string; cardId: string };

export const LIBRARY: Route = { kind: "library" };

function isMode(segment: string): segment is QueueMode {
  return segment === "review" || segment === "practice";
}

/**
 * Read a route out of a hash (with or without its `#`). Segments are decoded
 * *after* the split, so a deck id containing a slash survives the round trip.
 */
export function parseRoute(hash: string): Route {
  let parts: string[];
  try {
    parts = hash
      .replace(/^#/, "")
      .split("/")
      .filter((segment) => segment.length > 0)
      .map(decodeURIComponent);
  } catch {
    // A malformed percent escape is not an address.
    return LIBRARY;
  }

  if (parts.length === 0) return LIBRARY;
  if (parts.length === 1 && parts[0] === "new-deck") {
    return { kind: "write-deck" };
  }

  const [head, deckId, leaf, cardId] = parts;
  if (head !== "deck" || !deckId) return LIBRARY;

  if (parts.length === 3 && leaf === "new-card") {
    return { kind: "write-card", deckId };
  }
  if (parts.length === 3 && leaf && isMode(leaf)) {
    return { kind: "session", deckId, mode: leaf };
  }
  if (parts.length === 4 && leaf === "practice" && cardId) {
    return { kind: "card", deckId, cardId };
  }
  return LIBRARY;
}

/** The hash a route is written as — always absolute, always with its `#`. */
export function formatRoute(route: Route): string {
  const enc = encodeURIComponent;
  switch (route.kind) {
    case "library":
      return "#/";
    case "write-deck":
      return "#/new-deck";
    case "write-card":
      return `#/deck/${enc(route.deckId)}/new-card`;
    case "session":
      return `#/deck/${enc(route.deckId)}/${route.mode}`;
    case "card":
      return `#/deck/${enc(route.deckId)}/practice/${enc(route.cardId)}`;
  }
}

/* ------------------------------------------------------------------ */
/* The live route                                                      */
/* ------------------------------------------------------------------ */

type Listener = (route: Route) => void;

const listeners = new Set<Listener>();

/**
 * A question to ask before a *history* navigation is applied. Returning `false`
 * holds the current screen in place; the guard is handed a `proceed` callback
 * to run once the user has answered yes.
 *
 * Only one is ever installed — the writing desk is the only screen with
 * anything to ask (a generation in flight), and it asks the same question its
 * own back button asks.
 */
export type LeaveGuard = (proceed: () => void) => boolean;

let guard: LeaveGuard | null = null;

/**
 * The slice of `history` the guarded-navigation dance needs, named so it can be
 * simulated: what that dance is judged on is the shape of the stack it leaves
 * behind, and a real browser will not let a test look at one.
 */
export interface HistoryLike {
  pushState(data: unknown, unused: string, url: string): void;
  replaceState(data: unknown, unused: string, url: string): void;
  back(): void;
}

interface Traversal {
  /** The route the address bar has just moved to. */
  target: () => Route;
  /** The route still on screen. */
  here: () => Route;
  commit: (route: Route) => void;
  hist: HistoryLike;
}

/**
 * The `hashchange` handler, minus the browser.
 *
 * Every `hashchange` is a *traversal* — `navigate` uses `pushState`, which
 * fires nothing — so this is the only place the leave guard is consulted, and
 * the only place the history stack needs repairing.
 *
 * Holding a traversal means putting the address bar back where it was, which
 * costs a `pushState` on top of the entry the traversal landed on. Answering
 * "yes" later therefore has to *undo that push* rather than rewrite the address
 * in place: rewriting left `[#/, #/]` behind, where the next back press
 * traverses to an identical fragment — `popstate` fires, `hashchange` does not,
 * and the button appears dead. One `history.back()` retraces the push exactly,
 * whatever the held traversal was: one step, several, or a forward.
 */
export function createHashListener({
  target,
  here,
  commit,
  hist,
}: Traversal): () => void {
  /** Set while the `back()` above is in flight — that hop is already answered. */
  let resuming = false;

  return () => {
    const next = target();
    const apply = () => {
      // Normalises the address (and, on the guarded path, re-points it at the
      // route the user actually asked for).
      hist.replaceState(null, "", formatRoute(next));
      commit(next);
    };

    if (resuming) {
      resuming = false;
      apply();
      return;
    }

    if (guard) {
      let held = false;
      const proceed = () => {
        if (!held) return;
        held = false;
        resuming = true;
        hist.back();
      };
      if (!guard(proceed)) {
        held = true;
        hist.pushState(null, "", formatRoute(here()));
        return;
      }
    }
    apply();
  };
}

/**
 * Go to a route. This is the deliberate path — a button was pressed — so it
 * never consults the leave guard; screens that need to ask ask first.
 */
export function navigate(route: Route, options?: { replace?: boolean }): void {
  const url = formatRoute(route);
  if (options?.replace) history.replaceState(null, "", url);
  else history.pushState(null, "", url);
  // `pushState` fires neither `popstate` nor `hashchange`, so the subscribers
  // have to be told by hand.
  for (const listener of [...listeners]) listener(route);
}

/**
 * The route the address bar is currently on, kept in sync with `navigate` and
 * with the browser's own back/forward (which fire `hashchange`).
 */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));

  // What to put back in the address bar if a guard holds a navigation.
  const here = useRef(route);
  here.current = route;

  useEffect(() => {
    const onHashChange = createHashListener({
      target: () => parseRoute(location.hash),
      here: () => here.current,
      commit: setRoute,
      hist: history,
    });

    listeners.add(setRoute);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      listeners.delete(setRoute);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  return route;
}

/**
 * Reload and tab-close abandon a run just as thoroughly as a back press, and
 * they are the two the guard cannot ask about itself — only the browser can.
 * The wording is the browser's; this event has not carried a message of ours
 * for years.
 */
function warnBeforeUnload(e: BeforeUnloadEvent): void {
  e.preventDefault();
  // Still what some browsers read to decide the event was cancelled at all.
  e.returnValue = "";
}

/** Install `ask` as the leave guard; the returned function takes it back down. */
export function installGuard(ask: LeaveGuard): () => void {
  guard = ask;
  window.addEventListener("beforeunload", warnBeforeUnload);
  return () => {
    if (guard !== ask) return;
    guard = null;
    window.removeEventListener("beforeunload", warnBeforeUnload);
  };
}

/** Install `ask` as the leave guard while it is non-null. */
export function useLeaveGuard(ask: LeaveGuard | null): void {
  useEffect(() => (ask ? installGuard(ask) : undefined), [ask]);
}
