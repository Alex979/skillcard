/**
 * `bun test src/web/router.test.ts`
 *
 * The router is two pure functions and a `hashchange` listener. The two
 * functions are where the obvious bugs would be — a route that formats to
 * something it cannot parse back leaves the back button walking to the wrong
 * screen, silently, and a deck id with a slash or a space in it is exactly the
 * kind of thing that only breaks in the field.
 *
 * The listener needs a history stack rather than a browser, which is why it is
 * built by `createHashListener` around a {@link HistoryLike}: the bug it is
 * written against was not visible on screen at all, only in the entries left
 * behind afterwards.
 */
import { describe, expect, test } from "bun:test";
import {
  createHashListener,
  formatRoute,
  installGuard,
  LIBRARY,
  parseRoute,
  type HistoryLike,
  type Route,
} from "./router";

const ROUTES: Route[] = [
  LIBRARY,
  { kind: "write-deck" },
  { kind: "write-card", deckId: "http-caching" },
  { kind: "session", deckId: "http-caching", mode: "review" },
  { kind: "session", deckId: "http-caching", mode: "practice" },
  { kind: "card", deckId: "http-caching", cardId: "c_01h9" },
];

/** Ids that are not URL-safe, which the deck registry does not forbid. */
const AWKWARD = ["a b", "a/b", "él", "100%", "a?b#c", "a&b=c"];

describe("parseRoute / formatRoute", () => {
  test("every route survives the round trip", () => {
    for (const route of ROUTES) {
      expect(parseRoute(formatRoute(route))).toEqual(route);
    }
  });

  test("awkward ids survive the round trip", () => {
    for (const id of AWKWARD) {
      for (const route of [
        { kind: "write-card", deckId: id },
        { kind: "session", deckId: id, mode: "practice" },
        { kind: "card", deckId: id, cardId: id },
      ] satisfies Route[]) {
        const hash = formatRoute(route);
        expect(hash).not.toContain(" ");
        expect(parseRoute(hash)).toEqual(route);
      }
    }
  });

  test("the library is the address of nothing in particular", () => {
    for (const hash of ["", "#", "#/", "/", "#//"]) {
      expect(parseRoute(hash)).toEqual(LIBRARY);
    }
  });

  test("an unreadable hash is the library, not a crash", () => {
    for (const hash of [
      "#/nowhere",
      "#/deck",
      "#/deck//review",
      "#/deck/x",
      "#/deck/x/nonsense",
      "#/deck/x/review/extra",
      "#/deck/x/new-card/y",
      "#/new-deck/x",
      "#/deck/%zz/review",
    ]) {
      expect(parseRoute(hash), hash).toEqual(LIBRARY);
    }
  });

  test("only the two real queue modes are session routes", () => {
    expect(parseRoute("#/deck/x/review")).toEqual({
      kind: "session",
      deckId: "x",
      mode: "review",
    });
    expect(parseRoute("#/deck/x/practice")).toEqual({
      kind: "session",
      deckId: "x",
      mode: "practice",
    });
    expect(parseRoute("#/deck/x/cram")).toEqual(LIBRARY);
  });

  test("a single card is a practice route with the card on the end", () => {
    expect(parseRoute("#/deck/x/practice/c_1")).toEqual({
      kind: "card",
      deckId: "x",
      cardId: "c_1",
    });
  });

  test("a trailing slash is not a segment", () => {
    expect(parseRoute("#/deck/x/review/")).toEqual({
      kind: "session",
      deckId: "x",
      mode: "review",
    });
  });

  test("a hash reads the same with or without its #", () => {
    for (const route of ROUTES) {
      const hash = formatRoute(route);
      expect(parseRoute(hash.slice(1))).toEqual(route);
    }
  });

  test("every route formats to an absolute hash", () => {
    for (const route of ROUTES) {
      expect(formatRoute(route).startsWith("#/")).toBe(true);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Holding a traversal                                                 */
/* ------------------------------------------------------------------ */

/** Everything `installGuard` touches on the window. Bun's runtime has no DOM. */
const unloadEvents: string[] = [];
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    addEventListener: (type: string) => unloadEvents.push(`+${type}`),
    removeEventListener: (type: string) => unloadEvents.push(`-${type}`),
  },
});

/**
 * A history stack with just enough behaviour to show what a held-then-answered
 * traversal leaves behind. `back()` fires the listener exactly when a browser
 * would: when the *hash* changed, which is what made the old duplicate entry a
 * dead button rather than a cosmetic wart.
 */
class Stack implements HistoryLike {
  entries: string[];
  index: number;
  /** A back press that walked off the end — out of the app entirely. */
  left = false;
  onHashChange: () => void = () => {};

  constructor(...entries: string[]) {
    this.entries = entries;
    this.index = entries.length - 1;
  }

  get url(): string {
    return this.entries[this.index]!;
  }

  pushState(_data: unknown, _unused: string, url: string): void {
    this.entries = [...this.entries.slice(0, this.index + 1), url];
    this.index = this.entries.length - 1;
  }

  replaceState(_data: unknown, _unused: string, url: string): void {
    this.entries[this.index] = url;
  }

  back(): void {
    if (this.index === 0) {
      this.left = true;
      return;
    }
    const from = this.url;
    this.index -= 1;
    if (this.url !== from) this.onHashChange();
  }
}

/** A stack, wired to a listener, with the route it is currently showing. */
function desk(...entries: string[]) {
  const hist = new Stack(...entries);
  let showing = parseRoute(hist.url);
  hist.onHashChange = createHashListener({
    target: () => parseRoute(hist.url),
    here: () => showing,
    commit: (route) => {
      showing = route;
    },
    hist,
  });
  return { hist, showing: () => showing };
}

const WRITE_DECK: Route = { kind: "write-deck" };

describe("the leave guard and the history stack", () => {
  test("an unguarded back press is applied as it stands", () => {
    const { hist, showing } = desk("#/", "#/new-deck");
    hist.back();
    expect(showing()).toEqual(LIBRARY);
    expect(hist.entries).toEqual(["#/", "#/new-deck"]);
    expect(hist.index).toBe(0);
  });

  test("a held back press leaves the screen and the address together", () => {
    const { hist, showing } = desk("#/", "#/new-deck");
    const release = installGuard(() => false);
    try {
      hist.back();
      expect(showing()).toEqual(WRITE_DECK);
      expect(hist.url).toBe("#/new-deck");
    } finally {
      release();
    }
  });

  test("answering yes leaves one back press between here and the way out", () => {
    const { hist, showing } = desk("#/", "#/new-deck");
    let asked = 0;
    let pending: (() => void) | null = null;
    const release = installGuard((proceed) => {
      asked += 1;
      pending = proceed;
      return false;
    });
    try {
      hist.back();
      pending!();

      expect(showing()).toEqual(LIBRARY);
      expect(hist.url).toBe("#/");
      // The bug: this used to be ["#/", "#/"] with the cursor on the second,
      // so the next back press moved between two identical fragments — no
      // `hashchange`, nothing on screen, a button that did nothing.
      expect(hist.entries).toEqual(["#/", "#/new-deck"]);
      expect(hist.index).toBe(0);
      // The hop the user already authorised is not a fresh question.
      expect(asked).toBe(1);

      hist.back();
      expect(hist.left).toBe(true);
    } finally {
      release();
    }
  });

  test("answering yes twice does not walk the stack twice", () => {
    const { hist } = desk("#/", "#/new-deck");
    let pending: (() => void) | null = null;
    const release = installGuard((proceed) => {
      pending = proceed;
      return false;
    });
    try {
      hist.back();
      pending!();
      pending!();
      expect(hist.index).toBe(0);
      expect(hist.left).toBe(false);
    } finally {
      release();
    }
  });

  test("answering no leaves the next back press to ask again", () => {
    const { hist, showing } = desk("#/", "#/new-deck");
    let asked = 0;
    const release = installGuard(() => {
      asked += 1;
      return false;
    });
    try {
      hist.back();
      hist.back();
      expect(asked).toBe(2);
      expect(showing()).toEqual(WRITE_DECK);
      expect(hist.url).toBe("#/new-deck");
    } finally {
      release();
    }
  });

  test("a guard is a beforeunload warning for exactly as long as it is up", () => {
    unloadEvents.length = 0;
    const release = installGuard(() => true);
    expect(unloadEvents).toEqual(["+beforeunload"]);
    release();
    expect(unloadEvents).toEqual(["+beforeunload", "-beforeunload"]);
  });
});
