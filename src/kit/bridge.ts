/**
 * The card side of the host bridge (SPEC §3.3 / §3.4).
 *
 * A card runs in an `<iframe sandbox="allow-scripts">` with no
 * `allow-same-origin`, so its origin is "null" and `postMessage` is its only
 * channel. Messages are `{ type, payload }` in both directions; outbound ones
 * go to `parent` with targetOrigin `"*"` (an opaque origin cannot name itself).
 *
 * This module is a singleton: exactly one `message` listener is installed for
 * the whole card, and every hook subscribes through it. The wire format is
 * frozen — nothing here may add, rename, or reorder a message type.
 */

/** Handler for one inbound host message. `payload` is never undefined. */
export type HostMessageHandler = (
  type: string,
  payload: Record<string, unknown>,
) => void;

const handlers = new Set<HostMessageHandler>();
let listening = false;

function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: unknown; payload?: unknown } | null;
    if (!data || typeof data.type !== "string") return;
    const payload =
      data.payload && typeof data.payload === "object"
        ? (data.payload as Record<string, unknown>)
        : {};
    // Copy first: a handler may unsubscribe (or subscribe) while we iterate.
    for (const handler of [...handlers]) handler(data.type, payload);
  });
}

/** Post one `{ type, payload }` message to the host. Never throws. */
export function sendToHost(type: string, payload?: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.parent.postMessage({ type, payload }, "*");
  } catch (err) {
    // A card that cannot reach its host has nowhere to report that, so the
    // console is the end of the line.
    console.error("[skillcard/kit] postMessage failed", err);
  }
}

/** Subscribe to every inbound host message. Returns an unsubscribe function. */
export function onHostMessage(handler: HostMessageHandler): () => void {
  listen();
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

let counter = 0;

/**
 * A fresh service `requestId`.
 *
 * Deliberately **not** `crypto.randomUUID()`: that throws outside a secure
 * context, and the card frame is an opaque origin served over whatever the host
 * page was served over (see `src/web/uid.ts`). A counter plus time plus a little
 * randomness is more than enough — these ids only correlate a reply with its
 * request inside one card session.
 */
export function nextRequestId(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}
