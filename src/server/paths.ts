import { resolve } from "node:path";

/**
 * All runtime paths resolve against the process CWD so the server behaves the
 * same whether it runs from source (`src/server/index.ts`) or from the bundle
 * (`dist/server/index.js`).
 */
const root = resolve(process.env.SKILLCARD_ROOT ?? process.cwd());

export const PATHS = {
  root,
  decks: resolve(root, process.env.SKILLCARD_DECKS ?? "decks"),
  data: resolve(root, process.env.SKILLCARD_DATA ?? "data"),
  db: resolve(root, process.env.SKILLCARD_DATA ?? "data", "skillcard.sqlite"),
  webDist: resolve(root, process.env.SKILLCARD_WEB_DIST ?? "dist/web"),
};

export const PORT = Number(process.env.PORT ?? 5174);
export const IS_PROD = process.env.NODE_ENV === "production";
