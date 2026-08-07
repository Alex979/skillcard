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
    const onHashChange = () => {
      const next = parseRoute(location.hash);
      const apply = () => {
        // Normalises the address (and, on the guarded path, re-points it at the
        // route the user actually asked for).
        history.replaceState(null, "", formatRoute(next));
        setRoute(next);
      };
      if (guard && !guard(apply)) {
        history.pushState(null, "", formatRoute(here.current));
        return;
      }
      apply();
    };

    listeners.add(setRoute);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      listeners.delete(setRoute);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  return route;
}

/** Install `ask` as the leave guard while it is non-null. */
export function useLeaveGuard(ask: LeaveGuard | null): void {
  useEffect(() => {
    if (!ask) return;
    guard = ask;
    return () => {
      if (guard === ask) guard = null;
    };
  }, [ask]);
}
