import { createContext, useContext, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import type { CardMeta, HostInitPayload, Outcome, Theme } from "../shared/types";
import { sendToHost } from "./bridge";
import { mulberry32 } from "./rand";

/**
 * What every card gets from the runtime: the `host:init` payload, a seeded PRNG,
 * and the three lifecycle messages a card is allowed to send on its own behalf.
 */
export interface CardApi {
  /** The card's `meta.json`, exactly as the host sent it. */
  meta: CardMeta;
  /** Host seed for this review (SPEC §3.4). Drives all randomization. */
  seed: number;
  /** Correlation id for the review session; useful in `progress` notes. */
  sessionId: string;
  /** The `--sc-*` map the runtime already applied to `:root`. */
  theme: Theme;
  /** mulberry32 seeded from {@link seed}. Stable for the life of the card. */
  rand: () => number;
  /**
   * End the card (SPEC §3.3). Sends `card:complete` at most once — later calls
   * are ignored, so a double-click cannot post two reviews.
   */
  complete: (outcome?: Outcome) => void;
  /** Optional telemetry breadcrumb, e.g. `"3/5 tests passing"`. */
  progress: (payload: string | Record<string, unknown>) => void;
  /** Report an unrecoverable failure; the host offers skip / regenerate. */
  error: (message: string) => void;
  /** True when `meta.llm.enabled` — the card may call {@link useLlm}. */
  llmEnabled: boolean;
  /** True when `meta.grading.rubric` is set — the card may call {@link useGrade}. */
  gradingEnabled: boolean;
}

const CardContext = createContext<CardApi | null>(null);

/** Stand-in metadata for the (rare) case where `host:init` never arrives. */
function fallbackMeta(): CardMeta {
  return {
    id: "card",
    specVersion: 1,
    title: typeof document === "undefined" ? "Card" : document.title || "Card",
    scheduling: "adhoc",
  };
}

interface ProviderProps {
  /** `null` while the runtime is falling back after a missing `host:init`. */
  init: HostInitPayload | null;
  children: ReactNode;
}

/**
 * Installed by the runtime around every card. Card authors never render this —
 * `__SC_BOOT` does.
 */
export function CardProvider({ init, children }: ProviderProps) {
  const done = useRef(false);

  const value = useMemo<CardApi>(() => {
    const meta = init?.meta ?? fallbackMeta();
    const seed = typeof init?.seed === "number" ? init.seed : 1;
    return {
      meta,
      seed,
      sessionId: init?.sessionId ?? "",
      theme: init?.theme ?? {},
      rand: mulberry32(seed),
      complete(outcome?: Outcome) {
        if (done.current) return;
        done.current = true;
        sendToHost("card:complete", outcome ? { outcome } : {});
      },
      progress(payload: string | Record<string, unknown>) {
        sendToHost(
          "card:progress",
          typeof payload === "string" ? { note: payload } : payload,
        );
      },
      error(message: string) {
        sendToHost("card:error", { message });
      },
      llmEnabled: meta.llm?.enabled === true,
      gradingEnabled:
        typeof meta.grading?.rubric === "string" &&
        meta.grading.rubric.trim().length > 0,
    };
  }, [init]);

  return <CardContext.Provider value={value}>{children}</CardContext.Provider>;
}

/**
 * The card's handle on the host: `meta`, `seed`, a seeded `rand()`, and
 * `complete` / `progress` / `error`.
 */
export function useCard(): CardApi {
  const value = useContext(CardContext);
  if (!value) {
    throw new Error(
      "useCard() was called outside the skillcard runtime. A card must be the " +
        "default export of card.tsx; the runtime mounts it for you.",
    );
  }
  return value;
}
