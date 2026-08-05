import type {
  CardBrief,
  DeckBuildSummary,
  DeckCardProgress,
  DeckPlan,
  GenerateResult,
  StageEvent,
} from "../shared/types";
import { SseDecoder } from "./CardFrame";

/**
 * Client half of the generation API (SPEC §6). The three long-running routes
 * stream Server-Sent Events, so they are consumed here rather than through the
 * plain-JSON helpers in `api.ts`.
 *
 * Every stream ends in exactly one terminal event: `result` / `done`, or
 * `error`. A stream that closes without one is itself reported as an error, so
 * a dropped connection can never leave the UI spinning forever.
 */

export interface GenerateEvents {
  onStage?: (event: StageEvent) => void;
  onBrief?: (brief: CardBrief) => void;
  onResult?: (result: GenerateResult) => void;
  onPlan?: (plan: DeckPlan) => void;
  onCard?: (card: DeckCardProgress) => void;
  onDone?: (summary: DeckBuildSummary) => void;
  onError?: (message: string) => void;
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { message?: string; error?: string };
    return body.message ?? body.error ?? text;
  } catch {
    return text.trim() || `${res.status} ${res.statusText}`;
  }
}

async function stream(
  path: string,
  body: unknown,
  events: GenerateEvents,
  signal?: AbortSignal,
): Promise<void> {
  let settled = false;
  const fail = (message: string) => {
    if (settled) return;
    settled = true;
    events.onError?.(message);
  };

  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) return;
    fail((err as Error).message || "The request failed.");
    return;
  }

  if (!res.ok || !res.body) {
    fail(await errorMessage(res));
    return;
  }

  const reader = res.body.getReader();
  const utf8 = new TextDecoder();
  const decoder = new SseDecoder();

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const ev of decoder.push(utf8.decode(value, { stream: true }))) {
        const data = JSON.parse(ev.data) as Record<string, unknown>;
        switch (ev.event) {
          case "stage":
            events.onStage?.(data as unknown as StageEvent);
            break;
          case "brief":
            events.onBrief?.(data.brief as CardBrief);
            break;
          case "result":
            settled = true;
            events.onResult?.(data as unknown as GenerateResult);
            break;
          case "plan":
            events.onPlan?.(data as unknown as DeckPlan);
            break;
          case "card":
            events.onCard?.(data as unknown as DeckCardProgress);
            break;
          case "done":
            settled = true;
            events.onDone?.(data as unknown as DeckBuildSummary);
            break;
          case "error":
            fail((data.message as string) ?? "Generation failed.");
            break;
        }
      }
    }
  } catch (err) {
    if (signal?.aborted) return;
    fail((err as Error).message || "The generation stream failed.");
    return;
  }

  if (!settled) fail("The generation stream ended without a result.");
}

/** Journey 1: brief → implementation → checks. Saves nothing. */
export function generateCard(
  body: { deckId: string; prompt: string },
  events: GenerateEvents,
  signal?: AbortSignal,
) {
  return stream("/api/generate", body, events, signal);
}

/**
 * Same brief, repaired execution. Regenerate is `generateCard` with the same
 * prompt. `source` is the previewed `card.tsx`; `html` covers a legacy preview.
 */
export function fixCard(
  body: { brief: CardBrief; source?: string; html?: string; complaint: string },
  events: GenerateEvents,
  signal?: AbortSignal,
) {
  return stream("/api/generate/fix", body, events, signal);
}

/** Journey 2: plan a deck, then build and auto-save every card in it. */
export function generateDeck(
  body: { prompt: string; deckId?: string },
  events: GenerateEvents,
  signal?: AbortSignal,
) {
  return stream("/api/generate/deck", body, events, signal);
}

export interface KeepResponse {
  ok: true;
  cardId: string;
  deckId: string;
  path: string;
}

/**
 * The commit point of journey 1 — the only call that writes a card to disk.
 *
 * The compiled bundle is deliberately not sent: the server recompiles `source`
 * and saves the result, so `card.js` on disk is always the build of the
 * `card.tsx` that passed the checks.
 */
export async function keepCard(body: {
  deckId: string;
  brief: CardBrief;
  meta: GenerateResult["meta"];
  /** `format: "react"` — the previewed `card.tsx`. */
  source?: string;
  /** `format: "html"` — a legacy previewed document. */
  html?: string;
  userPrompt: string;
}): Promise<KeepResponse> {
  const res = await fetch("/api/generate/keep", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()) as KeepResponse;
}
