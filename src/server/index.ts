import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { existsSync } from "node:fs";
import { openDb } from "./db";
import { CardRegistry } from "./decks";
import { createApi } from "./routes";
import { IS_PROD, PATHS, PORT } from "./paths";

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

console.log(`[skillcard] listening on http://localhost:${PORT}`);

export default { port: PORT, fetch: app.fetch };
