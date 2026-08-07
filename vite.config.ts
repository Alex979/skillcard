import { defineConfig, type Connect, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

/** The Hono API port. Vite proxies /api here in dev. */
const API_PORT = Number(process.env.PORT ?? 5174);
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);

/**
 * Let the card frame use the self-hosted fonts.
 *
 * Cards render in an `<iframe sandbox="allow-scripts">` — an opaque origin. An
 * `about:srcdoc` document inherits its embedder's base URL, so the `@font-face`
 * rules in `src/kit/runtime/styles.ts` resolve `/fonts/*.woff2` against this
 * dev server; but font fetches are always CORS-mode and an opaque origin sends
 * `Origin: null`, so without this header the browser discards every response
 * and the cards silently fall back to system type. The production equivalent
 * lives in `src/server/index.ts`.
 *
 * Scoped to `/fonts/` deliberately: nothing else the dev server holds should be
 * readable cross-origin.
 */
const fontCors = (): Plugin => {
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (req.url?.startsWith("/fonts/")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    next();
  };
  return {
    name: "skillcard:font-cors",
    // `configureServer`/`configurePreviewServer` run before Vite's own
    // middlewares, so the header is set by the time static serving replies.
    configureServer: (server) => {
      server.middlewares.use(middleware);
    },
    configurePreviewServer: (server) => {
      server.middlewares.use(middleware);
    },
  };
};

export default defineConfig(({ command }) => ({
  root: resolve(__dirname, "src/web"),
  plugins: [react(), tailwindcss(), fontCors()],
  resolve: {
    // Mirrors the tsconfig path, so anything under src/ can import the kit by
    // its package name. The SPA itself does not — the kit ships to cards via
    // the server-built vendor chunk, never through this bundle.
    alias: { "@skillcard/kit": resolve(__dirname, "src/kit/index.ts") },
  },
  server: {
    port: WEB_PORT,
    // Never silently fall forward to the next free port: the port after this
    // one is the API's, and stealing it produces a dead dev environment that
    // looks like it started fine. Fail loudly instead.
    strictPort: true,
    // Listen on every interface so the app is reachable from phones on the LAN.
    host: true,
    proxy: {
      // Regex, not the bare "/api" prefix: a string key is a prefix match, so
      // "/api" also swallowed the module request for src/web/api.ts ("/api.ts").
      // Hono has no such route, served index.html instead, and the HTML-typed
      // module response blanked the page before React could mount.
      //
      // 127.0.0.1, not "localhost": on Windows localhost resolves to ::1 first,
      // and if the API is only bound on IPv4 the proxy dies with ECONNREFUSED /
      // EACCES against the v6 address.
      "^/api/": { target: `http://127.0.0.1:${API_PORT}`, changeOrigin: true },
    },
  },
  preview: {
    port: WEB_PORT,
    strictPort: true,
    host: true,
  },
  // The production build downlevels its output, but the dev server ships source
  // modules essentially as-authored — so a slightly older mobile browser can
  // parse the built app fine and still white-screen on a dev module before
  // React mounts. Pinning the dev transform target closes that gap.
  //
  // Scoped to `serve`: esbuild transform options apply to build too, and
  // overriding the target there changes the shipped bundle. Production output
  // stays governed by `build.target` alone.
  esbuild: command === "serve" ? { target: "es2020" } : {},
  optimizeDeps: {
    // Same floor for pre-bundled dependencies, which dev serves as-is.
    esbuildOptions: { target: "es2020" },
  },
  build: {
    outDir: resolve(__dirname, "dist/web"),
    emptyOutDir: true,
  },
}));
