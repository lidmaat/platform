import { Document, Page, Text } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { PDF_CACHE, pdfKey, renderPdf } from "./render-pdf";

const doc = (text: string) => (
  <Document>
    <Page>
      <Text>{text}</Text>
    </Page>
  </Document>
);

describe("renderPdf", () => {
  it("draws a document with the same key once, also when asked twice at the same time", async () => {
    const key = pdfKey("test", { text: "a", n: Math.random() });
    const [a, b] = await Promise.all([renderPdf(doc("a"), { key }), renderPdf(doc("a"), { key })]);
    expect(a).toBe(b);
    expect(await renderPdf(doc("a"), { key })).toBe(a);
    expect(a.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("draws again without a key, and for other inputs", async () => {
    const one = await renderPdf(doc("b"));
    expect(await renderPdf(doc("b"))).not.toBe(one);
    expect(pdfKey("test", { x: 1 })).not.toBe(pdfKey("test", { x: 2 }));
    expect(pdfKey("test", { x: 1 })).toBe(pdfKey("test", { x: 1 }));
  });

  it("keeps at most PDF_CACHE.entries documents", async () => {
    const entries = PDF_CACHE.entries;
    PDF_CACHE.entries = 2;
    try {
      const keys = [1, 2, 3].map((n) => pdfKey("evict", { n, r: Math.random() }));
      const first = await renderPdf(doc("1"), { key: keys[0] });
      await renderPdf(doc("2"), { key: keys[1] });
      await renderPdf(doc("3"), { key: keys[2] });
      expect(await renderPdf(doc("1"), { key: keys[0] })).not.toBe(first);
    } finally {
      PDF_CACHE.entries = entries;
    }
  });
});
