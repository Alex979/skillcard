import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

const PORT = Number(process.env.PORT ?? 5174);

export default defineConfig({
  root: resolve(__dirname, "src/web"),
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: `http://localhost:${PORT}`, changeOrigin: true },
    },
  },
  build: {
    outDir: resolve(__dirname, "dist/web"),
    emptyOutDir: true,
  },
});
