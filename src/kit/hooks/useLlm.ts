import { useCallback, useEffect, useRef, useState } from "react";
import type { LlmRequestBody } from "../../shared/types";
import { nextRequestId, onHostMessage, sendToHost } from "../bridge";
import { useCard } from "../context";

/** One turn to the raw LLM service. Same shape as the `card:llm` payload. */
export type LlmRequest = LlmRequestBody;

/** How a turn ended. `send()` resolves with this and never rejects. */
export interface LlmResult {
  /** Everything streamed before the turn ended. */
  text: string;
  /** Set when the host answered `host:llm:error`. */
  error: string | null;
  /** Set when the card abandoned the turn (`cancel()` or unmount). */
  cancelled: boolean;
}

export interface UseLlm {
  /** Text accumulated for the current (or most recent) turn. */
  text: string;
  /** True between `card:llm` and `host:llm:done` / `:error`. */
  streaming: boolean;
  /** The last `host:llm:error` message, or `null`. */
  error: string | null;
  /**
   * `meta.llm.enabled`. False means the host will reject `card:llm`, so hide
   * the affordance rather than letting the learner hit an error.
   */
  enabled: boolean;
  /** Start a turn. Starting a second one abandons the first. */
  send: (request: LlmRequest) => Promise<LlmResult>;
  /** Abandon the in-flight turn; later chunks for it are dropped. */
  cancel: () => void;
  /** Clear `text` / `error` (and abandon anything in flight). */
  reset: () => void;
}

/**
 * The streaming LLM service (SPEC §3.6): sends `card:llm` and folds
 * `host:llm:chunk` / `:done` / `:error` back into React state.
 *
 * Every turn carries its own `requestId` and only replies bearing the *current*
 * id are accepted, so a late chunk from an abandoned turn can never leak into
 * the next one. The wire has no cancel message — `cancel()` means "stop
 * listening", not "stop the server".
 */
export function useLlm(): UseLlm {
  const { llmEnabled } = useCard();
  const [text, setText] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The turn we are currently willing to hear from. */
  const pending = useRef<{
    id: string;
    text: string;
    settle: (result: LlmResult) => void;
  } | null>(null);

  const abandon = useCallback((cancelled: boolean) => {
    const turn = pending.current;
    if (!turn) return;
    pending.current = null;
    turn.settle({ text: turn.text, error: null, cancelled });
  }, []);

  useEffect(() => {
    const off = onHostMessage((type, payload) => {
      const turn = pending.current;
      if (!turn || payload.requestId !== turn.id) return;

      if (type === "host:llm:chunk") {
        const chunk = typeof payload.text === "string" ? payload.text : "";
        if (!chunk) return;
        turn.text += chunk;
        setText(turn.text);
      } else if (type === "host:llm:done") {
        pending.current = null;
        setStreaming(false);
        turn.settle({ text: turn.text, error: null, cancelled: false });
      } else if (type === "host:llm:error") {
        const message =
          typeof payload.message === "string" && payload.message.length > 0
            ? payload.message
            : "The AI request failed.";
        pending.current = null;
        setStreaming(false);
        setError(message);
        turn.settle({ text: turn.text, error: message, cancelled: false });
      }
    });
    return () => {
      off();
      // Unmounting orphans the turn; resolve it so nobody awaits forever.
      abandon(true);
    };
  }, [abandon]);

  const send = useCallback(
    (request: LlmRequest): Promise<LlmResult> => {
      abandon(true);
      setText("");
      setError(null);
      setStreaming(true);

      const id = nextRequestId("llm");
      return new Promise<LlmResult>((resolve) => {
        pending.current = { id, text: "", settle: resolve };
        sendToHost("card:llm", {
          requestId: id,
          messages: request.messages,
          system: request.system,
          maxTokens: request.maxTokens,
        });
      });
    },
    [abandon],
  );

  const cancel = useCallback(() => {
    if (!pending.current) return;
    abandon(true);
    setStreaming(false);
  }, [abandon]);

  const reset = useCallback(() => {
    abandon(true);
    setStreaming(false);
    setText("");
    setError(null);
  }, [abandon]);

  return { text, streaming, error, enabled: llmEnabled, send, cancel, reset };
}
