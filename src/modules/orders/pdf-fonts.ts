import path from "node:path";
import { Font } from "@react-pdf/renderer";

// The fonts every PDF reader has write Western European letters only: "Şahin" would come out as "^ahin". A text with
// other letters gets IBM Plex (Latin, Greek, Cyrillic) of the same kind, embedded in the PDF. The files are in public/
// because that folder is next to the server everywhere it runs, as the migrations are.

const EMBEDDED = {
  Helvetica: "IBMPlexSans-Regular",
  "Helvetica-Bold": "IBMPlexSans-Bold",
  "Times-Roman": "IBMPlexSerif-Regular",
  "Times-Bold": "IBMPlexSerif-Bold",
  Courier: "IBMPlexMono-Regular",
  "Courier-Bold": "IBMPlexMono-Bold",
} as const;

export type PdfFont = keyof typeof EMBEDDED;

for (const family of Object.values(EMBEDDED))
  Font.register({ family, src: path.join(process.cwd(), "public/pdf-fonts", `${family}.woff`) });

/** Windows-1252: what the standard fonts of a PDF can write. */
const STANDARD = /^[\s\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;

/** The font family to write `text` in: the standard one, or its embedded stand-in when it lacks a letter. */
export function pdfFont(standard: PdfFont, text: string): string {
  if (STANDARD.test(text)) return standard;
  // Plex Mono has no Greek.
  if (/\p{Script=Greek}/u.test(text)) standard = standard.replace("Courier", "Helvetica") as PdfFont;
  return EMBEDDED[standard];
}
