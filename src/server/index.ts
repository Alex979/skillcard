import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { cardRuntimeRoutes } from "./cardRuntimeRoutes";
import { openDb } from "./db";
import { CardRegistry } from "./decks";
import { createApi } from "./routes";
import { HOSTNAME, IS_PROD, PATHS, PORT } from "./paths";
import { initTelemetry } from "./telemetry";

/** Loopback plus every non-internal IPv4 address, for a useful startup log. */
function listenUrls(port: number): string[] {
  const urls = [`http://localhost:${port}`];
  if (HOSTNAME !== "0.0.0.0") return [`http://${HOSTNAME}:${port}`];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === "IPv4" && !addr.internal) {
        urls.push(`http://${addr.address}:${port}  (LAN)`);
      }
    }
  }
  return urls;
}

// Tracing is opt-in (LOGFIRE_TOKEN). Awaited here so the first request is
// already instrumented — and because registering the AI SDK's telemetry
// integration must happen before any model call, not merely before the first
// request. A failure to start leaves tracing off and boots anyway.
await initTelemetry();

const db = openDb();
const registry = new CardRegistry(db);

const { count, errors } = registry.refresh();
console.log(`[skillcard] indexed ${count} card(s) from ${PATHS.decks}`);
for (const err of errors) console.warn(`[skillcard] skipped card — ${err}`);

const app = new Hono();

/**
 * Let the card frame use the self-hosted fonts, and let it keep them.
 *
 * A card renders in an `<iframe sandbox="allow-scripts">` — no
 * `allow-same-origin`, so it is an opaque origin. Its `srcdoc` document still
 * inherits this server's base URL, so the `@font-face` rules the kit injects
 * (src/kit/runtime/styles.ts) resolve `/fonts/*.woff2` here; but font fetches
 * are always CORS-mode, and an opaque origin sends `Origin: null`. Without
 * this header the response is fetched and then thrown away, and every card
 * quietly renders in system type. Mirrored for the dev server in
 * `vite.config.ts`.
 *
 * The fonts are also the one thing here that must *not* be `no-store`: every
 * card mounts a fresh `srcdoc` document with its own font fetches, so under the
 * blanket policy below each card in a session re-downloads the whole subset set
 * (~130KB). The files are content-addressed by stem — a different cut is a
 * different name — so they take the immutable year. This runs **outside** the
 * `no-store` middleware (registered first, so its post-`next()` half runs last)
 * purely so this header is the one that survives; the exemption stays here
 * rather than becoming a path test in a middleware that has no other business
 * knowing about fonts.
 */
app.use("/fonts/*", async (c, next) => {
  await next();
  c.header("Access-Control-Allow-Origin", "*");
  // Only a font that was actually found: a 404 keeps the default no-store.
  if (c.res.ok) c.header("Cache-Control", "public, max-age=31536000, immutable");
});

app.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.route("/api", createApi(db, registry));

// The `format: "react"` runtime: vendor chunks the host inlines into the card
// frame. Mounted before the /api/* catch-all below.
app.route("/api/card-runtime", cardRuntimeRoutes);

// Rescan on demand (meta.json on disk stays the source of truth).
app.post("/api/reindex", (c) => c.json(registry.refresh()));

app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

// Prod: serve the Vite build. Dev: the Vite dev server owns the frontend and
// proxies /api here, so there is nothing static to serve.
if (existsSync(PATHS.webDist)) {
  const relDist = PATHS.webDist.slice(PATHS.root.length + 1).split("\\").join("/");
  app.use("/*", serveStatic({ root: relDist }));
  // A font path that matches no file is a missing font, not a deep link into
  // the SPA — without this the fallback below answers a mistyped stem with 200
  // and a page of HTML, which dev (Vite) never does.
  app.all("/fonts/*", (c) => c.text("not found", 404));
  app.get("*", serveStatic({ path: `${relDist}/index.html` }));
} else if (IS_PROD) {
  console.warn(
    `[skillcard] no frontend build at ${PATHS.webDist} — run \`bun run build\``,
  );
}

for (const url of listenUrls(PORT)) console.log(`[skillcard] listening on ${url}`);

// Bind every interface (not just loopback) so the app and the API are reachable
// from other devices on the LAN — phones hit http://<lan-ip>:PORT directly, and
// in dev the Vite proxy hits 127.0.0.1:PORT.
//
// `idleTimeout` is raised from Bun's 10s default because generation streams
// (SPEC §6) go quiet for as long as the model takes to write a card — the
// default cut every one of them off mid-implementation. 255 is Bun's maximum;
// the generation routes also heartbeat, so the connection is never truly idle.
export default {
  port: PORT,
  hostname: HOSTNAME,
  idleTimeout: 255,
  fetch: app.fetch,
};
