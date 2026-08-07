/**
 * View-model helpers for the library (docs/design.md §6.1).
 *
 * Everything here turns scheduler facts into the terse marginalia the desk
 * speaks in: "5 due", "2d", "on demand", "nothing due until tomorrow". Kept out
 * of the components so the wording lives in one place — the copy is part of the
 * design, not an implementation detail of a row.
 */
import type { Archetype, CardSummary, DeckSummary } from "../shared/types";

/** Cards that can ever be queued — `adhoc` is launch-only (SPEC §4). */
export const practicable = (deck: DeckSummary): number =>
  deck.cards.filter((c) => c.meta.scheduling !== "adhoc").length;

export const plural = (n: number, word: string): string =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

/** The mono pill on a card row. Uppercased by `.tag`, so these are labels. */
const ARCHETYPE_TAG: Record<Archetype, string> = {
  choice: "Choice",
  "code-challenge": "Code",
  "free-response": "Free",
  flip: "Flip",
  explorable: "Explore",
  custom: "Custom",
};

export const archetypeTag = (archetype: Archetype | undefined): string =>
  ARCHETYPE_TAG[archetype ?? "custom"] ?? "Custom";

/**
 * When a card next wants attention, in as few characters as possible:
 * `on demand` for adhoc, `due now` for anything waiting, and otherwise the
 * coarsest unit that still says something — `40m`, `6h`, `2d`.
 */
export function dueNote(
  card: CardSummary,
  now = Date.now(),
): { text: string; due: boolean } {
  if (card.meta.scheduling === "adhoc")
    return { text: "on demand", due: false };
  if (card.due || !card.dueAt) return { text: "due now", due: true };

  const ms = new Date(card.dueAt).getTime() - now;
  if (!Number.isFinite(ms)) return { text: "scheduled", due: false };
  if (ms <= 0) return { text: "due now", due: true };

  const minutes = ms / 60_000;
  if (minutes < 60)
    return { text: `${Math.max(1, Math.round(minutes))}m`, due: false };
  const hours = minutes / 60;
  if (hours < 24) return { text: `${Math.round(hours)}h`, due: false };
  const days = hours / 24;
  if (days < 365)
    return { text: `${Math.max(1, Math.round(days))}d`, due: false };
  return { text: `${Math.max(1, Math.round(days / 365))}y`, due: false };
}

/** Whole calendar days between two instants — "tomorrow" is a date, not 24h. */
function dayGap(from: Date, to: Date): number {
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const b = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** "tomorrow" / "Friday" / "12 Mar" — how the desk names a future day. */
export function nextDueWord(iso: string, now = new Date()): string | null {
  return whenWord(iso, now);
}

/** "tomorrow" / "Friday" / "12 Mar" — how the shelf names a future day. */
function whenWord(iso: string, now: Date): string | null {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return null;
  const days = dayGap(now, then);
  if (days <= 0) return "later today";
  if (days === 1) return "tomorrow";
  if (days < 7) return then.toLocaleDateString(undefined, { weekday: "long" });
  return then.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * The shelf's one line of status. A deck of nothing but `adhoc` cards is never
 * due by design, so it says so rather than pretending to be waiting.
 */
export function shelfStatus(deck: DeckSummary, now = new Date()): string {
  if (practicable(deck) === 0) return "On demand";
  const when = deck.nextDue ? whenWord(deck.nextDue, now) : null;
  return when ? `Nothing due until ${when}` : "Nothing due";
}
