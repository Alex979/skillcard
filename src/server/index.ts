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

// Tracing is opt-in (LANGFUSE_* keys). Awaited here so the first request is
// already instrumented; a failure to start leaves it off and boots anyway.
await initTelemetry();

const db = openDb();
const registry = new CardRegistry(db);

const { count, errors } = registry.refresh();
console.log(`[skillcard] indexed ${count} card(s) from ${PATHS.decks}`);
for (const err of errors) console.warn(`[skillcard] skipped card — ${err}`);

const app = new Hono();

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
