import { useEffect, useRef } from "react";
import type { CardMeta, Outcome, Theme } from "../shared/types";

interface Props {
  meta: CardMeta;
  html: string;
  sessionId: string;
  seed: number;
  theme: Theme;
  onComplete: (outcome: Outcome | undefined) => void;
  onError: (message: string) => void;
}

/**
 * The host side of the card bridge (SPEC §3).
 *
 * One card is mounted at a time in an `<iframe sandbox="allow-scripts">` —
 * deliberately WITHOUT `allow-same-origin`, so the card runs in an opaque
 * origin and its only channel is postMessage. Card HTML is delivered by
 * `srcdoc`. Because the frame's origin is "null", messages to it must be sent
 * with targetOrigin "*"; inbound messages are authenticated by comparing
 * `event.source` with the frame's contentWindow instead.
 *
 * Wire format is `{ type, payload }`.
 */
export function CardFrame({
  meta,
  html,
  sessionId,
  seed,
  theme,
  onComplete,
  onError,
}: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const doneRef = useRef(false);

  // Handlers live in a ref so the bridge effect is bound once per card and a
  // parent re-render can never re-arm the "already completed" guard.
  const handlers = useRef({ onComplete, onError, meta, sessionId, seed, theme });
  handlers.current = { onComplete, onError, meta, sessionId, seed, theme };

  useEffect(() => {
    doneRef.current = false;

    function send(type: string, payload: unknown) {
      frameRef.current?.contentWindow?.postMessage({ type, payload }, "*");
    }

    function onMessage(event: MessageEvent) {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown; payload?: unknown } | null;
      if (!data || typeof data.type !== "string") return;

      const h = handlers.current;

      switch (data.type) {
        case "card:ready":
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

        // llm / grade services are not implemented in v0.
        case "card:llm":
        case "card:grade":
          console.warn("[skillcard] host service not available in v0:", data.type);
          break;

        default:
          console.debug("[skillcard] ignoring unknown message", data.type);
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // Rebind once per mounted card; `key` on this component forces a remount.
  }, [meta.id]);

  return (
    <iframe
      ref={frameRef}
      className="min-h-[420px] w-full flex-1 rounded-card border border-card-border bg-card-bg sm:min-h-[520px]"
      title={meta.title}
      sandbox="allow-scripts"
      srcDoc={html}
    />
  );
}
