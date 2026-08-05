/**
 * Client-side id generation, shared by the host app and the card kit.
 *
 * Lives in `src/shared` because both sides need exactly the same thing and both
 * sides run in a browser context where the obvious answer is unavailable:
 * `crypto.randomUUID()` is **not** exposed outside a secure context, and neither
 * a plain-HTTP LAN origin (e.g. http://10.0.0.185:5174) nor the card frame's
 * opaque origin is one — calling it there throws and takes the whole React tree
 * down with it. These ids are correlation keys (a review, a service request),
 * never security tokens, so time plus randomness is a perfectly good substitute.
 *
 * `crypto.getRandomValues` *is* available in insecure contexts, so prefer it and
 * fall back to `Math.random` only when there is no crypto object at all.
 */

/** A unique-enough id, optionally prefixed. */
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
