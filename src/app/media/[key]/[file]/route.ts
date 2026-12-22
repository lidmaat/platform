import type { NextRequest } from "next/server";
import { outputFormat, parseVariant, variantPath } from "@/core/files";
import { findPublicFile } from "@/modules/files";
import { storage } from "@/modules/files";

// Public images: /media/<key>/<width>.webp, icons .png (design doc 02 §2.21). A key never
// changes content, so browsers and proxies may keep it forever.

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest, ctx: RouteContext<"/media/[key]/[file]">) {
  const { key, file } = await ctx.params;
  const variant = parseVariant(key, file);
  if (!variant) return notFound();

  const row = await findPublicFile(variant.key);
  if (!row?.widths.includes(variant.width) || outputFormat(row.purpose) !== variant.format) return notFound();

  const etag = `"${row.storageKey}-${variant.width}"`;
  const headers = {
    "Content-Type": `image/${variant.format}`,
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: etag,
  };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });

  const stored = await storage().get(variantPath(variant.key, variant.width, variant.format));
  if (!stored) return notFound();
  return new Response(stored.body, { headers: { ...headers, "Content-Length": String(stored.size) } });
}
