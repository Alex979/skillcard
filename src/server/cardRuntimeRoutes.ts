import { Hono } from "hono";
import { createHash } from "node:crypto";
import {
  buildVendorChunk,
  isVendorChunk,
  VENDOR_CHUNKS,
  type VendorChunk,
} from "./cardBuild";

/**
 * `GET /api/card-runtime?chunk=core|three` — the vendor chunks a react card
 * runs against.
 *
 * The host fetches these, then inlines them into the card frame's `srcdoc`:
 * the frame itself has no network access, so it can never request this route.
 * Chunks are built lazily and cached for the life of the process, and the
 * client caches each one, so this is a handful of requests per session, not per
 * card.
 *
 * Each response carries an `ETag` over the chunk text. That is what makes the
 * client's cache exact rather than time-based: `bun --watch` restarts the
 * server on a kit edit while the SPA stays alive, so a page-lifetime cache
 * would keep injecting the *old* runtime into freshly compiled cards. With a
 * validator, the client revalidates and either gets a 304 (nothing changed,
 * nothing re-downloaded) or the new chunk.
 */
export const cardRuntimeRoutes = new Hono();

/** ETags are per chunk text, which is fixed for the life of the process. */
const etags = new Map<VendorChunk, string>();

function etagFor(chunk: VendorChunk, js: string): string {
  let tag = etags.get(chunk);
  if (tag === undefined) {
    tag = `"${createHash("sha256").update(js).digest("base64url").slice(0, 27)}"`;
    etags.set(chunk, tag);
  }
  return tag;
}

/**
 * RFC 9110 §13.1.2 — `If-None-Match` is a comma-separated list, `*`, or an
 * entity tag that may be weak. Weak comparison is the right one for a GET.
 */
function noneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const weaken = (tag: string) => tag.trim().replace(/^W\//, "");
  return header
    .split(",")
    .some((candidate) => {
      const tag = candidate.trim();
      return tag === "*" || weaken(tag) === weaken(etag);
    });
}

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
    const etag = etagFor(chunk, js);
    // `no-cache` is "revalidate before reusing", not "do not store": the point
    // is that the conditional request happens and usually costs a 304.
    const headers = {
      "content-type": "text/javascript; charset=utf-8",
      etag,
      "cache-control": "no-cache",
    };

    if (noneMatch(c.req.header("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(js, { headers });
  } catch (err) {
    console.error(`[skillcard] card runtime chunk "${chunk}" failed to build`, err);
    return c.json(
      { error: "chunk_build_failed", message: (err as Error).message },
      500,
    );
  }
});
