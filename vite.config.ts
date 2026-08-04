import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

/** The Hono API port. Vite proxies /api here in dev. */
const API_PORT = Number(process.env.PORT ?? 5174);
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);

export default defineConfig(({ command }) => ({
  root: resolve(__dirname, "src/web"),
  plugins: [react(), tailwindcss()],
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
