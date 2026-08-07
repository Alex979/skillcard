import { Component, useEffect, useState } from "react";
import type { ComponentType, ErrorInfo, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  HostInitPayload,
  HostThemePayload,
  Theme,
} from "../../shared/types";
import { onHostMessage, sendToHost } from "../bridge";
import { CardProvider } from "../context";
import { BASE_CSS } from "./styles";

/**
 * How long the runtime waits for `host:init` before rendering the card anyway.
 *
 * `host:init` is the host's reply to `card:ready`, so in practice it lands
 * within a frame. Rendering nothing until it arrives is what lets a card read
 * `seed` and `meta` synchronously on its first render — a `useState` initializer
 * that derives from the seed must not see a placeholder first. The timeout is
 * the escape hatch for a card opened outside the host (or by a host that never
 * answers): the card renders with a default seed rather than a blank frame.
 */
const HOST_INIT_TIMEOUT_MS = 1500;

/** The shape `__SC_BOOT` is handed: the card module's exports. */
export interface CardModule {
  default?: unknown;
  [key: string]: unknown;
}

let booted = false;
let reportedFatal = false;

function fatal(message: string): void {
  if (reportedFatal) return;
  reportedFatal = true;
  sendToHost("card:error", { message });
}

function injectBaseStyles(): void {
  const style = document.createElement("style");
  style.setAttribute("data-skillcard", "base");
  style.textContent = BASE_CSS;
  document.head.appendChild(style);
}

/**
 * Write the host palette onto `:root` (SPEC §3.4). Inline properties beat the
 * fallbacks in BASE_CSS.
 *
 * Every entry is validated rather than trusted: this runs for `host:init` and
 * again for every `host:theme` push, and a payload that is not a map of custom
 * properties must be ignored, not allowed to set real CSS properties on the
 * document root.
 */
function applyTheme(theme: Theme | undefined): void {
  if (!theme || typeof theme !== "object") return;
  const root = document.documentElement;
  for (const name of Object.keys(theme)) {
    const value = theme[name];
    if (name.startsWith("--") && typeof value === "string") {
      root.style.setProperty(name, value);
    }
  }
}

/**
 * Follow the host's theme for the life of the frame (SPEC §3.4).
 *
 * `host:init` carries the palette once, which is enough to paint but not enough
 * to *stay* right: the user can flip Paper ↔ Lamplight while a card is open.
 * Installed by `boot` rather than by the card runtime so a card that never
 * mounted — the fatal path below — still follows the flip.
 */
function followHostTheme(): void {
  onHostMessage((type, payload) => {
    if (type !== "host:theme") return;
    applyTheme((payload as Partial<HostThemePayload>).theme);
  });
}

/**
 * The one piece of markup the runtime owns rather than the card: what the frame
 * shows when there is no card to show. Both fatal paths — a card that threw
 * while rendering, and a `card.tsx` that never exported a component — render
 * through this, so the two states cannot drift apart.
 */
function Fatal({ title, body }: { title: string; body: string }) {
  return (
    <div className="sc-fatal">
      <h1 className="sc-fatal__title">{title}</h1>
      <p className="sc-fatal__body">{body}</p>
    </div>
  );
}

class CardErrorBoundary extends Component<
  { children: ReactNode },
  { message: string | null }
> {
  state: { message: string | null } = { message: null };

  static getDerivedStateFromError(error: unknown) {
    return { message: (error as Error)?.message || String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[skillcard/kit] card threw", error, info);
    fatal(`The card threw while rendering: ${(error as Error)?.message || String(error)}`);
  }

  render() {
    if (this.state.message === null) return this.props.children;
    return <Fatal title="This card stopped working" body={this.state.message} />;
  }
}

function CardRuntime({ Component: Card }: { Component: ComponentType }) {
  const [state, setState] = useState<{
    init: HostInitPayload | null;
    ready: boolean;
  }>({ init: null, ready: false });

  useEffect(() => {
    const off = onHostMessage((type, payload) => {
      if (type !== "host:init") return;
      applyTheme(payload.theme as Theme | undefined);
      // Latch: a late `host:init` must not swap the seed out from under a card
      // that already rendered against the fallback.
      setState((prev) =>
        prev.ready ? prev : { init: payload as unknown as HostInitPayload, ready: true },
      );
    });
    const timer = window.setTimeout(() => {
      setState((prev) => (prev.ready ? prev : { init: null, ready: true }));
    }, HOST_INIT_TIMEOUT_MS);

    // Announce only once the listener is live, so the reply cannot be missed.
    sendToHost("card:ready");

    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, []);

  if (!state.ready) return null;

  return (
    <CardProvider init={state.init}>
      <CardErrorBoundary>
        <Card />
      </CardErrorBoundary>
    </CardProvider>
  );
}

/** Forward uncaught frame errors to the host — otherwise a broken card just goes blank. */
function installGlobalErrorReporting(): void {
  window.addEventListener("error", (event) => {
    fatal(event.message || "The card threw an uncaught error.");
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = (event as PromiseRejectionEvent).reason;
    fatal(
      `Unhandled promise rejection: ${(reason as Error)?.message || String(reason)}`,
    );
  });
}

/**
 * `window.__SC_BOOT` — the entry point the host calls after injecting the card
 * bundle. Owns the whole lifecycle so a card only has to be a component:
 * base stylesheet, theme, `card:ready`, the error boundary, and the
 * single-`card:complete` guard.
 */
export function boot(exports: unknown): void {
  const cardModule = (exports ?? {}) as CardModule;
  if (booted) {
    console.warn("[skillcard/kit] __SC_BOOT called twice — ignoring");
    return;
  }
  booted = true;

  injectBaseStyles();
  followHostTheme();
  installGlobalErrorReporting();

  let container = document.getElementById("sc-root");
  if (!container) {
    container = document.createElement("div");
    container.id = "sc-root";
    document.body.appendChild(container);
  }

  const Card = cardModule?.default;
  if (typeof Card !== "function") {
    const message =
      "card.tsx must `export default` a React component — the runtime found " +
      (cardModule?.default === undefined
        ? "no default export."
        : `a ${typeof cardModule.default}.`);
    fatal(message);
    // Still announce readiness: the host's load check should report the real
    // error, not time out waiting for a card that will never start.
    sendToHost("card:ready");
    container.innerHTML = "";
    createRoot(container).render(
      <Fatal title="This card could not start" body={message} />,
    );
    return;
  }

  createRoot(container).render(
    <CardRuntime Component={Card as ComponentType} />,
  );
}
