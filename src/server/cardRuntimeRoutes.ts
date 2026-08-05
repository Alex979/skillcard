import { Hono } from "hono";
import { buildVendorChunk, isVendorChunk, VENDOR_CHUNKS } from "./cardBuild";

/**
 * `GET /api/card-runtime?chunk=core|three` — the vendor chunks a react card
 * runs against.
 *
 * The host fetches these, then inlines them into the card frame's `srcdoc`:
 * the frame itself has no network access, so it can never request this route.
 * Chunks are built lazily and cached for the life of the process, and the
 * client caches each one for the life of the page, so this is a handful of
 * requests per session, not per card.
 */
export const cardRuntimeRoutes = new Hono();

cardRuntimeRoutes.get("/", async (c) => {
  const chunk = c.req.query("chunk") ?? "core";
  if (!isVendorChunk(chunk)) {
    return c.json(
      {
        error: "unknown_chunk",
        message: `Unknown runtime chunk "${chunk}". Expected one of: ${VENDOR_CHUNKS.join(", ")}.`,
      },
      400,
    );
  }

  try {
    const js = await buildVendorChunk(chunk);
    return new Response(js, {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  } catch (err) {
    console.error(`[skillcard] card runtime chunk "${chunk}" failed to build`, err);
    return c.json(
      { error: "chunk_build_failed", message: (err as Error).message },
      500,
    );
  }
});
