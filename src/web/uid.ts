/**
 * A unique-enough id for client-side session identifiers.
 *
 * `crypto.randomUUID()` is **not** available outside a secure context, and a
 * plain-HTTP LAN origin (e.g. http://10.0.0.185:5174) is not one — calling it
 * there throws and takes the whole React tree down with it. Since these ids are
 * only correlation keys for reviews, not security tokens, a cheap
 * time-plus-randomness id is a perfectly good substitute.
 *
 * `crypto.getRandomValues` is available in insecure contexts, so use it when
 * present and fall back to Math.random otherwise.
 */
export function uid(prefix = ""): string {
  const time = Date.now().toString(36);
  let random: string;

  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") {
    const bytes = c.getRandomValues(new Uint8Array(8));
    random = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    random =
      Math.random().toString(36).slice(2, 10) +
      Math.random().toString(36).slice(2, 10);
  }

  return `${prefix}${time}${random}`;
}

/** A 32-bit seed for card randomization (SPEC §3.4 `host:init`). */
export function randomSeed(): number {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") {
    return c.getRandomValues(new Uint32Array(1))[0]! & 0x7fffffff;
  }
  return Math.floor(Math.random() * 2 ** 31);
}
