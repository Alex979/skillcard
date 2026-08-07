import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CardMeta,
  GradeResponse,
  LlmRequestBody,
  Outcome,
  Theme,
} from "../shared/types";
import { readCardTheme } from "./theme";

/**
 * What the frame is doing right now.
 *  - `loading` — fetching/building the vendor chunks; no iframe exists yet, so
 *    no `card:ready` can possibly arrive.
 *  - `mounted` — the iframe is in the DOM with its document; the card's own
 *    readiness clock starts here.
 *  - `failed`  — terminal: the card will never render (see `onError`).
 */
export type CardFramePhase = "loading" | "mounted" | "failed";

/** The frame's phase plus whatever that phase carries. */
type FrameState =
  | { status: "loading" }
  | { status: "mounted"; srcDoc: string }
  | { status: "failed"; message: string };

const NO_BODY_MESSAGE =
  "This card carries no document, so there is nothing to display.";

/** Html cards resolve synchronously; only react cards can start out loading. */
function initialFrameState(
  isReact: boolean,
  html: string | undefined,
): FrameState {
  if (isReact) return { status: "loading" };
  if (!html) return { status: "failed", message: NO_BODY_MESSAGE };
  return { status: "mounted", srcDoc: html };
}

interface Props {
  meta: CardMeta;
  /** `format: "html"` (or absent) — the card's complete document. */
  html?: string;
  /** `format: "react"` — the compiled `card.js` from `compileCard`. */
  js?: string;
  sessionId: string;
  seed: number;
  onComplete: (outcome: Outcome | undefined) => void;
  onError: (message: string) => void;
  /** Fired on `card:ready` — the generation preview uses it as the load check. */
  onReady?: () => void;
  /** Fired whenever the frame changes phase. Lets a host time the right thing. */
  onPhase?: (phase: CardFramePhase) => void;
}

/* ------------------------------------------------------------------ */
/* `format: "react"` — runtime chunks and the srcdoc shell             */
/* ------------------------------------------------------------------ */

/** One cached vendor chunk. `script` is already escaped for inline injection. */
interface ChunkEntry {
  script: Promise<string>;
  /** Whatever build identity the server reported, if any. */
  version: string | null;
  /** When this entry was last confirmed against the server. */
  checkedAt: number;
}

/**
 * How long a cached chunk may be reused without asking the server again.
 *
 * The chunks are rebuilt per server *boot*, not per page load, and in dev
 * `bun --watch` restarts the server on a kit edit while Vite keeps this SPA
 * alive — a page-lifetime cache therefore injects the OLD kit runtime into
 * freshly compiled cards, silently. Revalidating in dev bounds that staleness;
 * in production the server cannot change under a live page, so one fetch per
 * chunk per page is still right.
 *
 * Revalidation sends `If-None-Match` whenever the server gave us a version, so
 * the moment `/api/card-runtime` grows an `ETag` this becomes a 304 round trip
 * instead of a re-download — no client change needed.
 */
const CHUNK_REVALIDATE_MS = import.meta.env.DEV ? 5_000 : Infinity;

/** One in-flight-or-settled fetch per chunk, keyed by chunk name. */
const chunkCache = new Map<string, ChunkEntry>();

function loadRuntimeChunk(chunk: string): Promise<string> {
  const cached = chunkCache.get(chunk);
  if (cached && Date.now() - cached.checkedAt < CHUNK_REVALIDATE_MS) {
    return cached.script;
  }

  // Publish the entry before awaiting, so a second card mounting in the same
  // tick joins this fetch instead of starting its own.
  const entry: ChunkEntry = {
    script: Promise.resolve(""),
    version: cached?.version ?? null,
    checkedAt: Date.now(),
  };
  entry.script = fetch(`/api/card-runtime?chunk=${encodeURIComponent(chunk)}`, {
    cache: "no-cache",
    headers: cached?.version ? { "if-none-match": cached.version } : undefined,
  })
    .then(async (res) => {
      if (res.status === 304 && cached) return cached.script;
      if (!res.ok) throw new Error(await errorMessage(res));
      entry.version =
        res.headers.get("etag") ?? res.headers.get("x-skillcard-build");
      // Escape once, here: the result is identical for every card that inlines
      // this chunk, and it is 150–600KB of text.
      return inlineScript(await res.text());
    })
    .catch((err: unknown) => {
      // Never cache a failure: a server that has since recovered should work
      // on the next card without a page reload.
      if (chunkCache.get(chunk) === entry) chunkCache.delete(chunk);
      throw err;
    });
  chunkCache.set(chunk, entry);
  return entry.script;
}

/** Anything that would end (or comment out) the enclosing inline `<script>`. */
const SCRIPT_BREAKOUT = /<\/script|<!--/i;

/**
 * Make bundled JS safe to sit inside an inline `<script>`.
 *
 * The HTML parser ends a script at the first `</script`, wherever it appears —
 * including inside a string literal — and `<!--` opens an HTML-like comment
 * that swallows the rest. Both escapes are inert in JavaScript.
 *
 * Idempotent, and cheap on already-escaped text: the guard test avoids two
 * whole-string replacements (and the two copies they allocate) for the vendor
 * chunks, which are escaped once at fetch time.
 */
function inlineScript(js: string): string {
  if (!SCRIPT_BREAKOUT.test(js)) return js;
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
 * The frame's first script: a self-contained error reporter, installed before
 * any bundled code runs.
 *
 * The kit installs its own handlers, but only once `__SC_BOOT` is called — by
 * which point the core chunk and the card have already evaluated. A throw in
 * either of those used to leave `__SC_CARD` unset with nobody listening, so
 * boot reported the *symptom* ("no default export") and that fiction was what
 * reached the repair loop. This guard makes the frame report the real error,
 * verbatim, from the very first byte, and stands down (`__SC_GUARD.off()`) as
 * soon as boot has installed the kit's handlers so nothing is reported twice.
 *
 * `card:ready` is sent alongside a fatal report on purpose: the host's load
 * check should surface the actual error rather than time out waiting for a card
 * that will never start. It mirrors what the kit does for a bad default export.
 */
const GUARD_SCRIPT =
  `<script>\n` +
  `(function () {\n` +
  `  var g = { reported: false };\n` +
  `  window.__SC_GUARD = g;\n` +
  `  function post(type, payload) {\n` +
  `    try { window.parent.postMessage({ type: type, payload: payload }, "*"); } catch (e) {}\n` +
  `  }\n` +
  `  g.report = function (message) {\n` +
  `    if (g.reported) return;\n` +
  `    g.reported = true;\n` +
  `    post("card:error", { message: String(message) });\n` +
  `    post("card:ready", {});\n` +
  `    var root = document.getElementById("sc-root");\n` +
  `    if (root && !root.firstChild) {\n` +
  // Mirrors the kit's own `.sc-fatal` (kit/runtime/styles.ts) as closely as an
  // inline style can — the kit's stylesheet does not exist yet when the guard
  // fires, but the palette in the bootstrap <style> below does.
  `      var box = document.createElement("div");\n` +
  `      box.className = "sc-fatal";\n` +
  `      box.style.cssText = "margin:auto;width:min(560px,100%);padding:32px 28px";\n` +
  `      var h = document.createElement("h1");\n` +
  `      h.style.cssText = "margin:0 0 12px;font:560 22px/1.25 var(--sc-font-display);letter-spacing:-.015em;color:var(--sc-fg)";\n` +
  `      h.textContent = "This card could not start";\n` +
  `      var p = document.createElement("pre");\n` +
  `      p.style.cssText = "margin:0;padding:12px 16px;border-left:3px solid var(--sc-danger);border-radius:0 8px 8px 0;background:var(--sc-wash-danger);font:12.5px/1.55 var(--sc-font-mono);color:var(--sc-muted);white-space:pre-wrap;word-break:break-word";\n` +
  `      p.textContent = message;\n` +
  `      box.appendChild(h);\n` +
  `      box.appendChild(p);\n` +
  `      root.appendChild(box);\n` +
  `    }\n` +
  `  };\n` +
  `  function onError(event) {\n` +
  `    g.report((event && event.message) || "The card threw an uncaught error while loading.");\n` +
  `  }\n` +
  `  function onRejection(event) {\n` +
  `    var reason = event && event.reason;\n` +
  `    g.report("Unhandled promise rejection: " + ((reason && reason.message) || String(reason)));\n` +
  `  }\n` +
  `  g.off = function () {\n` +
  `    window.removeEventListener("error", onError);\n` +
  `    window.removeEventListener("unhandledrejection", onRejection);\n` +
  `  };\n` +
  `  window.addEventListener("error", onError);\n` +
  `  window.addEventListener("unhandledrejection", onRejection);\n` +
  `})();\n` +
  `</script>\n`;

/**
 * The frame's last script. Skips boot entirely if the guard already reported —
 * otherwise `__SC_BOOT(undefined)` would overwrite the real error with a
 * misleading "no default export" — and reports a missing `__SC_BOOT` rather
 * than leaving the frame blank until the host's timeout.
 */
const BOOT_SCRIPT =
  `<script>\n` +
  `(function () {\n` +
  `  var g = window.__SC_GUARD;\n` +
  `  if (g && g.reported) return;\n` +
  `  try {\n` +
  `    if (typeof window.__SC_BOOT !== "function") {\n` +
  `      throw new Error("The skillcard runtime did not load: window.__SC_BOOT is not defined.");\n` +
  `    }\n` +
  `    window.__SC_BOOT(window.__SC_CARD);\n` +
  `  } catch (err) {\n` +
  `    if (g) g.report((err && err.message) || String(err));\n` +
  `    return;\n` +
  `  }\n` +
  `  if (g) g.off();\n` +
  `})();\n` +
  `</script>\n`;

const DOC_HEAD =
  `<!doctype html>\n<html lang="en">\n<head>\n` +
  `<meta charset="utf-8" />\n` +
  `<meta name="viewport" content="width=device-width, initial-scale=1" />\n`;

const DOC_TAIL = `</body>\n</html>\n`;

/**
 * Anything that could break out of an inline `<style>` or a declaration, plus
 * the line breaks a formatted `color-mix()` carries through `getComputedStyle`.
 */
function cssValue(value: string): string {
  return value.replace(/[<>{};]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * A bootstrap `<style>` carrying the palette, written into the document itself
 * rather than waiting for `host:init`.
 *
 * Two things need it. The guard (above) runs before any kit code, so on a card
 * that throws while loading there is no stylesheet at all — its report would
 * otherwise render as black-on-nothing, unreadable under Lamplight. And a
 * healthy card gets its colours one paint earlier, which is the difference
 * between a card appearing and a card flashing. `applyTheme` still writes the
 * same values as inline properties on `:root` when `host:init` lands; inline
 * properties beat this block, so the two can never disagree.
 */
function bootstrapStyle(theme: Theme): string {
  const declarations = Object.entries(theme)
    .filter(([name, value]) => name.startsWith("--sc-") && typeof value === "string")
    .map(([name, value]) => `${name}:${cssValue(value)}`)
    .join(";");
  return (
    `<style>\n` +
    `:root{${declarations}}\n` +
    `html,body{height:100%}\n` +
    `body{margin:0;display:flex;background:var(--sc-bg);color:var(--sc-fg);` +
    `font-family:var(--sc-font);font-size:16px;line-height:1.6}\n` +
    `#sc-root{display:flex;flex:1;min-width:0}\n` +
    `</style>\n`
  );
}

/**
 * Assemble the document for a react card.
 *
 * Order is load-bearing: the guard arms error reporting, `core` creates
 * `window.__SC_MODULES` and `window.__SC_BOOT`, each library chunk adds itself
 * to the registry, the card's bundle reads the registry as it evaluates and
 * leaves its exports on `window.__SC_CARD`, and only then does `__SC_BOOT`
 * mount it. Every script is inline text: the frame is an opaque origin, so a
 * `<script src>` would be a cross-origin request the host cannot vouch for.
 * (The one thing the frame does fetch is `/fonts/*.woff2`, which the host
 * serves CORS-open for exactly this — see kit/runtime/styles.ts.)
 *
 * `libs` are the chunks named by `meta.libs`, in declaration order; nothing
 * here knows which libraries exist, so adding one needs no host change.
 */
export function buildReactSrcDoc(opts: {
  title: string;
  core: string;
  /** Library chunk sources, in the order `meta.libs` declared them. */
  libs?: string[];
  js: string;
  /** The `--sc-*` map, inlined so the frame is themed before any script runs. */
  theme?: Theme;
}): string {
  const libs = opts.libs ?? [];
  return (
    DOC_HEAD +
    `<title>${escapeHtml(opts.title)}</title>\n` +
    (opts.theme ? bootstrapStyle(opts.theme) : "") +
    `</head>\n<body>\n<div id="sc-root"></div>\n` +
    GUARD_SCRIPT +
    `<script>${inlineScript(opts.core)}</script>\n` +
    libs.map((lib) => `<script>${inlineScript(lib)}</script>\n`).join("") +
    `<script>${inlineScript(opts.js)}</script>\n` +
    BOOT_SCRIPT +
    DOC_TAIL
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
 * The frame owns the card's palette rather than taking it as a prop: it reads
 * `readCardTheme()` off the live document at every point that matters (the
 * bootstrap `<style>`, the `host:init` reply, and a `host:theme` push whenever
 * `data-theme` changes), so no host can hand a card a stale one.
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
  onComplete,
  onError,
  onReady,
  onPhase,
}: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const doneRef = useRef(false);
  const isReact = meta.format === "react";

  // The libraries this card's bundle expects, normalised once. `core` is always
  // injected and is not a library, so it can never appear here twice.
  const libNames = useMemo(() => {
    const seen = new Set<string>();
    for (const lib of meta.libs ?? []) {
      if (typeof lib === "string" && lib.length > 0 && lib !== "core") {
        seen.add(lib);
      }
    }
    return [...seen];
    // Compared by content, not identity: a fresh `meta` object with the same
    // libs must not rebuild the frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.libs?.join(",")]);

  // Explicit phases: "still assembling" and "will never render" are different
  // states, and conflating them (srcDoc === null) left a bodyless card sitting
  // on the loading placeholder forever.
  const [state, setState] = useState<FrameState>(() =>
    initialFrameState(isReact, html),
  );

  // Handlers live in a ref so the bridge effect is bound once per card and a
  // parent re-render can never re-arm the "already completed" guard.
  const handlers = useRef({
    onComplete,
    onError,
    onReady,
    onPhase,
    meta,
    sessionId,
    seed,
  });
  handlers.current = {
    onComplete,
    onError,
    onReady,
    onPhase,
    meta,
    sessionId,
    seed,
  };

  // Assemble the frame document. Legacy html cards are pass-through; react
  // cards need the vendor chunks first.
  useEffect(() => {
    if (!isReact) {
      setState(initialFrameState(false, html));
      if (!html) handlers.current.onError(NO_BODY_MESSAGE);
      return;
    }
    if (!js) {
      const message =
        'This card is `format: "react"` but carries no compiled bundle.';
      setState({ status: "failed", message });
      handlers.current.onError(message);
      return;
    }

    let cancelled = false;
    setState({ status: "loading" });

    void Promise.all([
      loadRuntimeChunk("core"),
      ...libNames.map((lib) => loadRuntimeChunk(lib)),
    ])
      .then(([core, ...libs]) => {
        if (cancelled) return;
        setState({
          status: "mounted",
          srcDoc: buildReactSrcDoc({
            title: handlers.current.meta.title,
            core,
            libs,
            js,
            // Read at build time, not at render time: a Paper ↔ Lamplight flip
            // between mounting the session and finishing the chunk fetch must
            // not bake the old palette into the document.
            theme: readCardTheme(),
          }),
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = `Could not load the card runtime: ${(err as Error).message}`;
        setState({ status: "failed", message });
        handlers.current.onError(message);
      });

    return () => {
      cancelled = true;
    };
    // `meta.id` keys the card; `js` changes when a preview is regenerated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReact, html, js, meta.id, libNames]);

  // Report the phase to the host. The readiness clock belongs on "mounted":
  // before that there is no iframe, so `card:ready` cannot arrive however
  // healthy the card is.
  useEffect(() => {
    handlers.current.onPhase?.(state.status);
  }, [state.status]);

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
            // Fresh, not a snapshot: the reply can land a long way after the
            // frame was assembled, and the theme may have flipped in between.
            theme: readCardTheme(),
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

    // `host:theme` (SPEC §3.4) — the mid-session half of the theme contract.
    // The card's palette arrives once in `host:init`, so without this a card
    // mounted before a Paper ↔ Lamplight flip would stay on the old palette
    // until it was remounted. `data-theme` on <html> is the only thing that
    // moves (theme.ts), and the host stylesheet has already recomputed by the
    // time the observer runs, so `readCardTheme()` here reads the new values.
    const themeWatch = new MutationObserver(() =>
      send("host:theme", { theme: readCardTheme() }),
    );
    themeWatch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      // Tearing down the frame orphans every in-flight service call: abort them
      // so no fetch outlives the card that asked for it.
      disposed = true;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      themeWatch.disconnect();
      window.removeEventListener("message", onMessage);
    };
    // Rebind once per mounted card; `key` on this component forces a remount.
  }, [meta.id]);

  // The raised paper sheet the card is printed on (docs/design.md §6.2). The
  // grain that belongs on it is added by whatever wraps the frame — an
  // `<iframe>` has no `::after` to carry it.
  const frameClass = "card-frame";

  // Only react cards can be pending. Holding the iframe back until the document
  // is ready keeps it to a single load, so `card:ready` fires once.
  if (state.status === "loading") {
    return (
      <div
        className={`${frameClass} u-mono flex items-center justify-center text-[11px] tracking-[0.08em] text-muted uppercase`}
      >
        Loading the card
      </div>
    );
  }

  // Terminal: there will never be a frame. Say so instead of pretending to
  // still be loading — the host also has the message via `onError`.
  if (state.status === "failed") {
    return (
      <div
        className={`${frameClass} flex flex-col items-center justify-center gap-3 p-8 text-center`}
      >
        <strong className="display text-[20px] font-[560]">
          This card could not be loaded
        </strong>
        <p className="max-w-md text-[13.5px] text-muted">{state.message}</p>
      </div>
    );
  }

  return (
    <iframe
      ref={frameRef}
      className={frameClass}
      title={meta.title}
      sandbox="allow-scripts"
      srcDoc={state.srcDoc}
    />
  );
}
