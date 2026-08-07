/**
 * `bun test src/web/router.test.ts`
 *
 * The router is two pure functions and a `hashchange` listener. The listener
 * needs a browser; the two functions are where the bugs would be — a route that
 * formats to something it cannot parse back leaves the back button walking to
 * the wrong screen, silently, and a deck id with a slash or a space in it is
 * exactly the kind of thing that only breaks in the field.
 */
import { describe, expect, test } from "bun:test";
import { formatRoute, LIBRARY, parseRoute, type Route } from "./router";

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
