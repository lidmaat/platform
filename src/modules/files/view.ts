import { type FilePurpose, mediaUrl, outputFormat } from "@/core/files";
import type { file } from "@/db/schema";

// How a file is shown to the API and pages. Kept apart from ./index.ts so showing an
// image does not load the image library.

export type FileView = {
  id: string;
  purpose: FilePurpose;
  filename: string;
  width: number;
  height: number;
  /** URL of the largest variant (WebP; PNG for icons). */
  url: string;
  /** Every variant, for `srcset`. */
  variants: { width: number; url: string }[];
};

export function toFileView(row: typeof file.$inferSelect): FileView {
  const widths = [...row.widths].sort((a, b) => a - b);
  const format = outputFormat(row.purpose);
  return {
    id: row.id,
    purpose: row.purpose,
    filename: row.filename,
    width: row.width,
    height: row.height,
    url: mediaUrl(row.storageKey, widths.at(-1)!, format),
    variants: widths.map((width) => ({ width, url: mediaUrl(row.storageKey, width, format) })),
  };
}
