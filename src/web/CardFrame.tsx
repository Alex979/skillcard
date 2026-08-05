import { useEffect, useRef, useState } from "react";
import type {
  CardMeta,
  GradeResponse,
  LlmRequestBody,
  Outcome,
  Theme,
} from "../shared/types";

interface Props {
  meta: CardMeta;
  /** `format: "html"` (or absent) — the card's complete document. */
  html?: string;
  /** `format: "react"` — the compiled `card.js` from `compileCard`. */
  js?: string;
  sessionId: string;
  seed: number;
  theme: Theme;
  onComplete: (outcome: Outcome | undefined) => void;
  onError: (message: string) => void;
  /** Fired on `card:ready` — the generation preview uses it as the load check. */
  onReady?: () => void;
}

/* ------------------------------------------------------------------ */
/* `format: "react"` — runtime chunks and the srcdoc shell             */
/* ------------------------------------------------------------------ */

/**
 * One in-flight-or-settled fetch per chunk, for the life of the page. The
 * chunks are rebuilt per server boot and are identical for every card, so
 * fetching `core` once and keeping it costs one request and buys instant
 * re-renders when the session moves between cards.
 */
const chunkCache = new Map<string, Promise<string>>();

function loadRuntimeChunk(chunk: "core" | "three"): Promise<string> {
  let pending = chunkCache.get(chunk);
  if (!pending) {
    pending = fetch(`/api/card-runtime?chunk=${chunk}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorMessage(res));
        return res.text();
      })
      .catch((err: unknown) => {
        // Never cache a failure: a server that has since recovered should work
        // on the next card without a page reload.
        chunkCache.delete(chunk);
        throw err;
      });
    chunkCache.set(chunk, pending);
  }
  return pending;
}

/**
 * Make bundled JS safe to sit inside an inline `<script>`.
 *
 * The HTML parser ends a script at the first `</script`, wherever it appears —
 * including inside a string literal — and `<!--` opens an HTML-like comment
 * that swallows the rest. Both escapes are inert in JavaScript.
 */
function inlineScript(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Assemble the document for a react card.
 *
 * Order is load-bearing: `core` creates `window.__SC_MODULES` and
 * `window.__SC_BOOT`, `three` adds to the registry, the card's bundle reads the
 * registry as it evaluates and leaves its exports on `window.__SC_CARD`, and
 * only then does `__SC_BOOT` mount it. Every script is inline text — the frame
 * is an opaque origin and cannot fetch anything.
 */
export function buildReactSrcDoc(opts: {
  title: string;
  core: string;
  three?: string;
  js: string;
}): string {
  const three = opts.three
    ? `<script>${inlineScript(opts.three)}</script>\n`
    : "";
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n` +
    `<meta charset="utf-8" />\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1" />\n` +
    `<title>${escapeHtml(opts.title)}</title>\n` +
    `</head>\n<body>\n<div id="sc-root"></div>\n` +
    `<script>${inlineScript(opts.core)}</script>\n` +
    three +
    `<script>${inlineScript(opts.js)}</script>\n` +
    `<script>window.__SC_BOOT(window.__SC_CARD);</script>\n` +
    `</body>\n</html>\n`
  );
}

/** One decoded SSE block: a named event plus its (joined) data payload. */
interface SseEvent {
  event: string;
  data: string;
}

/**
 * Incremental `text/event-stream` decoder. Feed it decoded text; it yields
 * whole events and keeps the trailing partial block in `buffer` for the next
 * chunk. One instance per request, so two concurrent streams can never share
 * a buffer.
 */
export class SseDecoder {
  private buffer = "";

  push(text: string): SseEvent[] {
    this.buffer += text;
    const out: SseEvent[] = [];
    const separator = /\r?\n\r?\n/;
    let match: RegExpExecArray | null;
    while ((match = separator.exec(this.buffer)) !== null) {
      const block = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const decoded = SseDecoder.decodeBlock(block);
      if (decoded) out.push(decoded);
    }
    return out;
  }

  private static decodeBlock(block: string): SseEvent | null {
    let event = "message";
    const data: string[] = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith(":") || rawLine.length === 0) continue;
      const colon = rawLine.indexOf(":");
      const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
      let value = colon === -1 ? "" : rawLine.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length === 0) return null;
    return { event, data: data.join("\n") };
  }
}

/** Pull a useful message out of a non-2xx JSON error body. */
async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { message?: string; error?: string };
    if (body.message) return body.message;
    if (body.error) return body.error;
  } catch {
    /* not JSON — fall through */
  }
  return text.trim() || `${res.status} ${res.statusText}`;
}

/**
 * The host side of the card bridge (SPEC §3).
 *
 * One card is mounted at a time in an `<iframe sandbox="allow-scripts">` —
 * deliberately WITHOUT `allow-same-origin`, so the card runs in an opaque
 * origin and its only channel is postMessage. Card HTML is delivered by
 * `srcdoc`. Because the frame's origin is "null", messages to it must be sent
 * with targetOrigin "*"; inbound messages are authenticated by comparing
 * `event.source` with the frame's contentWindow.
 *
 * Wire format is `{ type, payload }`.
 *
 * Host services (SPEC §3.6) are relayed here, never exposed to the card
 * directly: `card:llm` → `POST /api/llm` (SSE) → `host:llm:chunk` / `:done` /
 * `:error`, and `card:grade` → `POST /api/grade` → `host:grade:result`. The
 * card's `meta.json` gates both — `llm.enabled` for `card:llm`,
 * `grading.rubric` for `card:grade` — so a card cannot reach a service it
 * wasn't granted. Every in-flight request is keyed by its own `requestId` with
 * its own decoder and AbortController, so concurrent calls never interleave.
 *
 * Two card formats share all of that. `format: "html"` (or absent) hands the
 * card's own document straight to `srcdoc`, exactly as it always has.
 * `format: "react"` fetches the `@skillcard/kit` vendor chunks and assembles a
 * document around the compiled bundle — same sandbox, same bridge, same
 * messages; only the body of the frame is built differently.
 */
export function CardFrame({
  meta,
  html,
  js,
  sessionId,
  seed,
  theme,
  onComplete,
  onError,
  onReady,
}: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const doneRef = useRef(false);
  const isReact = meta.format === "react";

  // `null` means "still assembling" and only ever happens for react cards; the
  // legacy path resolves synchronously on the first render.
  const [srcDoc, setSrcDoc] = useState<string | null>(
    isReact ? null : (html ?? ""),
  );

  // Handlers live in a ref so the bridge effect is bound once per card and a
  // parent re-render can never re-arm the "already completed" guard.
  const handlers = useRef({
    onComplete,
    onError,
    onReady,
    meta,
    sessionId,
    seed,
    theme,
  });
  handlers.current = {
    onComplete,
    onError,
    onReady,
    meta,
    sessionId,
    seed,
    theme,
  };

  // Assemble the frame document. Legacy html cards are pass-through; react
  // cards need the vendor chunks first.
  useEffect(() => {
    if (!isReact) {
      setSrcDoc(html ?? "");
      return;
    }
    if (!js) {
      handlers.current.onError(
        'This card is `format: "react"` but carries no compiled bundle.',
      );
      return;
    }

    let cancelled = false;
    const wantsThree = meta.libs?.includes("three") === true;

    void Promise.all([
      loadRuntimeChunk("core"),
      wantsThree ? loadRuntimeChunk("three") : Promise.resolve(undefined),
    ])
      .then(([core, three]) => {
        if (cancelled) return;
        setSrcDoc(
          buildReactSrcDoc({ title: handlers.current.meta.title, core, three, js }),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        handlers.current.onError(
          `Could not load the card runtime: ${(err as Error).message}`,
        );
      });

    return () => {
      cancelled = true;
    };
    // `meta.id` keys the card; `js` changes when a preview is regenerated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReact, html, js, meta.id, meta.libs?.join(",")]);

  useEffect(() => {
    doneRef.current = false;

    /** requestId → abort handle for every service call still in flight. */
    const inFlight = new Map<string, AbortController>();
    let disposed = false;

    function send(type: string, payload: unknown) {
      if (disposed) return;
      frameRef.current?.contentWindow?.postMessage({ type, payload }, "*");
    }

    /** Read `requestId` off a service payload; services are useless without it. */
    function requestIdOf(payload: unknown): string | null {
      const id = (payload as { requestId?: unknown } | undefined)?.requestId;
      return typeof id === "string" && id.length > 0 ? id : null;
    }

    async function handleLlm(payload: unknown) {
      const requestId = requestIdOf(payload);
      if (!requestId) {
        console.warn("[skillcard] card:llm without a requestId — ignoring");
        return;
      }
      const fail = (message: string) =>
        send("host:llm:error", { requestId, message });

      if (handlers.current.meta.llm?.enabled !== true) {
        fail(
          "This card is not permitted to use the llm service. Set " +
            '`"llm": { "enabled": true }` in its meta.json.',
        );
        return;
      }
      if (inFlight.has(requestId)) {
        fail(`requestId "${requestId}" is already in flight.`);
        return;
      }

      const p = payload as Partial<LlmRequestBody>;
      const controller = new AbortController();
      inFlight.set(requestId, controller);

      try {
        const res = await fetch("/api/llm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            messages: p.messages,
            system: p.system,
            maxTokens: p.maxTokens,
          }),
        });

        if (!res.ok || !res.body) {
          fail(await errorMessage(res));
          return;
        }

        const reader = res.body.getReader();
        const utf8 = new TextDecoder();
        const decoder = new SseDecoder();
        let streamError: string | null = null;

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const ev of decoder.push(utf8.decode(value, { stream: true }))) {
            if (ev.event === "chunk") {
              const { text } = JSON.parse(ev.data) as { text?: string };
              if (text) send("host:llm:chunk", { requestId, text });
            } else if (ev.event === "error") {
              const { message } = JSON.parse(ev.data) as { message?: string };
              streamError = message ?? "The LLM stream failed.";
            }
            // `done` carries stop reason + usage; the bridge does not forward
            // it — the card's contract ends at host:llm:done.
          }
        }

        if (streamError) fail(streamError);
        else send("host:llm:done", { requestId });
      } catch (err) {
        if (controller.signal.aborted) return; // card went away; nobody to tell
        fail((err as Error).message || "The LLM request failed.");
      } finally {
        inFlight.delete(requestId);
      }
    }

    async function handleGrade(payload: unknown) {
      const requestId = requestIdOf(payload);
      if (!requestId) {
        console.warn("[skillcard] card:grade without a requestId — ignoring");
        return;
      }
      const fail = (message: string) =>
        send("host:grade:error", { requestId, message });

      const cardMeta = handlers.current.meta;
      if (
        typeof cardMeta.grading?.rubric !== "string" ||
        cardMeta.grading.rubric.trim().length === 0
      ) {
        fail(
          "This card has no grading.rubric in its meta.json, so the grade " +
            "service is not available to it.",
        );
        return;
      }
      if (inFlight.has(requestId)) {
        fail(`requestId "${requestId}" is already in flight.`);
        return;
      }

      const answer = (payload as { answer?: unknown }).answer;
      const controller = new AbortController();
      inFlight.set(requestId, controller);

      try {
        const res = await fetch("/api/grade", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            cardId: cardMeta.id,
            answer: typeof answer === "string" ? answer : "",
          }),
        });
        if (!res.ok) {
          fail(await errorMessage(res));
          return;
        }
        const result = (await res.json()) as GradeResponse;
        send("host:grade:result", {
          requestId,
          verdict: result.verdict,
          feedback: result.feedback,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        fail((err as Error).message || "The grade request failed.");
      } finally {
        inFlight.delete(requestId);
      }
    }

    function onMessage(event: MessageEvent) {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown; payload?: unknown } | null;
      if (!data || typeof data.type !== "string") return;

      const h = handlers.current;

      switch (data.type) {
        case "card:ready":
          h.onReady?.();
          send("host:init", {
            sessionId: h.sessionId,
            seed: h.seed,
            theme: h.theme,
            meta: h.meta,
          });
          break;

        case "card:complete": {
          if (doneRef.current) return;
          doneRef.current = true;
          const outcome = (data.payload as { outcome?: Outcome } | undefined)
            ?.outcome;
          h.onComplete(outcome);
          break;
        }

        case "card:progress":
          console.debug("[skillcard] card:progress", data.payload);
          break;

        case "card:error": {
          const message =
            (data.payload as { message?: string } | undefined)?.message ??
            "The card reported an error.";
          h.onError(message);
          break;
        }

        case "card:llm":
          void handleLlm(data.payload);
          break;

        case "card:grade":
          void handleGrade(data.payload);
          break;

        default:
          console.debug("[skillcard] ignoring unknown message", data.type);
      }
    }

    window.addEventListener("message", onMessage);
    return () => {
      // Tearing down the frame orphans every in-flight service call: abort them
      // so no fetch outlives the card that asked for it.
      disposed = true;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      window.removeEventListener("message", onMessage);
    };
    // Rebind once per mounted card; `key` on this component forces a remount.
  }, [meta.id]);

  const frameClass =
    "min-h-[420px] w-full flex-1 rounded-card border border-card-border bg-card-bg sm:min-h-[520px]";

  // Only react cards can be pending. Holding the iframe back until the document
  // is ready keeps it to a single load, so `card:ready` fires once.
  if (srcDoc === null) {
    return (
      <div
        className={`${frameClass} flex items-center justify-center text-[13px] text-muted`}
      >
        Loading the card runtime…
      </div>
    );
  }

  return (
    <iframe
      ref={frameRef}
      className={frameClass}
      title={meta.title}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
    />
  );
}
