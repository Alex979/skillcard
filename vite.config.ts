import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

/** The Hono API port. Vite proxies /api here in dev. */
const API_PORT = Number(process.env.PORT ?? 5174);
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);

export default defineConfig({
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
      // 127.0.0.1, not "localhost": on Windows localhost resolves to ::1 first,
      // and if the API is only bound on IPv4 the proxy dies with ECONNREFUSED /
      // EACCES against the v6 address.
      "/api": { target: `http://127.0.0.1:${API_PORT}`, changeOrigin: true },
    },
  },
  preview: {
    port: WEB_PORT,
    strictPort: true,
    host: true,
  },
  build: {
    outDir: resolve(__dirname, "dist/web"),
    emptyOutDir: true,
  },
});
