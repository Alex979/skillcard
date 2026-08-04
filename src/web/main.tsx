import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import "./styles.css";

// Dev-only, opt-in on-device console: load http://<lan-ip>:5173/?debug=1 on a
// phone to get an inspectable log of errors that would otherwise be invisible.
// `import.meta.env.DEV` is statically false in a production build, so the whole
// branch — and the dynamic import with it — is dropped from the bundle.
if (import.meta.env.DEV && new URLSearchParams(location.search).has("debug")) {
  void import("eruda").then(({ default: eruda }) => eruda.init());
}

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");

createRoot(el).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
