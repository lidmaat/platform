import { createHash } from "node:crypto";
import { renderToBuffer } from "@react-pdf/renderer";
import { DomainError } from "@/core/errors";
import { createGate, GateFullError } from "@/core/security/throttle";
import { processState } from "@/server/process-state";

// Laying out a PDF keeps the event loop busy for as long as it takes: with many at once (a sale's
// confirmation mails, a crowd downloading tickets) the stream of live updates and the checkout would
// stall behind them. One at a time per process; the others wait their turn.

const MAX_PARALLEL = 1;
/**
 * Downloads that may wait behind the one being drawn. More would only make each buyer wait longer while the
 * event loop stays busy: the next one hears `pdf_busy` (503) and tries again in a moment. Mails wait without a
 * limit: they are background work, retried anyway.
 */
export const MAX_WAITING_DOWNLOADS = 8;
/** PDFs kept, by what they show: the confirmation mail and the buyer's download of the same order draw it once. */
export const PDF_CACHE = { entries: 64, maxBytes: 32 * 1024 * 1024 };

const state = processState("pdf", () => ({
  gate: createGate(MAX_PARALLEL),
  // In order of last use (a hit moves to the end); a promise, so two asking at once share one drawing.
  cache: new Map<string, Promise<Buffer>>(),
  sizes: new Map<string, number>(),
}));

/** A cache key for a document drawn from these inputs: the same inputs give the same PDF. */
export function pdfKey(kind: string, inputs: unknown): string {
  return `${kind}:${createHash("sha256").update(JSON.stringify(inputs)).digest("base64url")}`;
}

function remember(key: string, pdf: Buffer) {
  const { cache, sizes } = state;
  if (!cache.has(key)) return;
  sizes.set(key, pdf.length);
  let bytes = [...sizes.values()].reduce((a, b) => a + b, 0);
  for (const oldest of cache.keys()) {
    if (cache.size <= PDF_CACHE.entries && bytes <= PDF_CACHE.maxBytes) break;
    if (oldest === key) continue;
    bytes -= sizes.get(oldest) ?? 0;
    cache.delete(oldest);
    sizes.delete(oldest);
  }
}

export function renderPdf(
  document: Parameters<typeof renderToBuffer>[0],
  options: { key?: string; download?: boolean } = {},
): Promise<Buffer> {
  const { cache, sizes, gate } = state;
  const { key } = options;
  const cached = key ? cache.get(key) : undefined;
  if (key && cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const drawing = gate
    .run(() => renderToBuffer(document), options.download ? { maxWaiting: MAX_WAITING_DOWNLOADS } : {})
    .catch((err: unknown) => {
      if (err instanceof GateFullError) throw new DomainError("pdf_busy");
      throw err;
    });
  if (!key) return drawing;
  cache.set(key, drawing);
  drawing.then(
    (pdf) => remember(key, pdf),
    () => {
      // A failed drawing is not kept: the next one tries again.
      if (cache.get(key) === drawing) {
        cache.delete(key);
        sizes.delete(key);
      }
    },
  );
  return drawing;
}
