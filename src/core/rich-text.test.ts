import { describe, expect, it } from "vitest";
import { isEmptyRichText, richTextFileIds, safeHref, sanitizeRichText } from "./rich-text";

const FILE = "0195f0c4-0000-7000-8000-000000000001";
const doc = (...content: unknown[]) => ({ type: "doc", content });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const text = (t: string, marks?: unknown[]) => ({ type: "text", text: t, ...(marks ? { marks } : {}) });

describe("sanitizeRichText", () => {
  it("keeps the allowed structure as it is", () => {
    const input = doc(
      { type: "heading", attrs: { level: 2 }, content: [text("Peter Pan")] },
      p(text("Een "), text("vrolijke", [{ type: "bold" }, { type: "italic" }]), { type: "hardBreak" }, text("musical")),
      { type: "bulletList", content: [{ type: "listItem", content: [p(text("Voor iedereen"))] }] },
      { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(text("Drie"))] }] },
      { type: "blockquote", content: [p(text("Prachtig!"))] },
      { type: "horizontalRule" },
      { type: "image", attrs: { fileId: FILE, alt: "De cast" } },
    );
    expect(sanitizeRichText(input)).toEqual(input);
  });

  it("drops what is not on the list: scripts, styles, unknown nodes and attributes", () => {
    const input = doc(
      { type: "html", content: [text("<script>alert(1)</script>")] },
      p(
        text("kleur", [
          { type: "textStyle", attrs: { color: "red" } },
          { type: "bold", attrs: { onclick: "x" } },
        ]),
      ),
      { type: "heading", attrs: { level: 1, class: "x" }, content: [text("Groot")] },
      { type: "codeBlock", content: [text("rm -rf /")] },
      { type: "paragraph", attrs: { style: "display:none" }, content: [text("ok")] },
    );
    expect(sanitizeRichText(input)).toEqual(
      doc(p(text("kleur", [{ type: "bold" }])), { type: "heading", attrs: { level: 2 }, content: [text("Groot")] }, p(text("ok"))),
    );
  });

  it("keeps only web and mail links", () => {
    const link = (href: string) => sanitizeRichText(doc(p(text("klik", [{ type: "link", attrs: { href, target: "_top" } }]))));
    expect(link("https://deplanken.be/info")).toEqual(
      doc(p(text("klik", [{ type: "link", attrs: { href: "https://deplanken.be/info" } }]))),
    );
    expect(link("mailto:info@deplanken.be")?.content[0]).toMatchObject({
      content: [{ marks: [{ attrs: { href: "mailto:info@deplanken.be" } }] }],
    });
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "/relative", "vbscript:x"]) {
      expect(link(bad)).toEqual(doc(p(text("klik"))));
    }
  });

  it("keeps images only as a reference to an uploaded file", () => {
    const img = (attrs: object) => sanitizeRichText(doc({ type: "image", attrs }));
    expect(img({ fileId: FILE, src: "https://evil.example/x.png", alt: " Cast ", title: "x" })).toEqual(
      doc({ type: "image", attrs: { fileId: FILE, alt: "Cast" } }),
    );
    expect(img({ src: "https://evil.example/x.png" })).toEqual(doc());
    expect(img({ fileId: "../../etc/passwd" })).toEqual(doc());
  });

  it("refuses what is not a document, and stops at huge or deep input", () => {
    expect(sanitizeRichText("<p>hi</p>")).toBeNull();
    expect(sanitizeRichText({ type: "paragraph" })).toBeNull();
    const many = sanitizeRichText(doc(...Array.from({ length: 6000 }, () => p(text("x")))));
    expect(many!.content.length).toBeLessThan(3000);
    let deep: unknown = p(text("bodem"));
    for (let i = 0; i < 50; i++) deep = { type: "blockquote", content: [deep] };
    expect(JSON.stringify(sanitizeRichText(doc(deep)))).not.toContain("bodem");
  });
});

describe("helpers", () => {
  it("know an empty document", () => {
    expect(isEmptyRichText(null)).toBe(true);
    expect(isEmptyRichText(sanitizeRichText(doc(p(), p(text("   ")))))).toBe(true);
    expect(isEmptyRichText(sanitizeRichText(doc(p(text("Hallo")))))).toBe(false);
    expect(isEmptyRichText(sanitizeRichText(doc({ type: "image", attrs: { fileId: FILE, alt: "" } })))).toBe(false);
  });

  it("list the files a document uses, once", () => {
    const d = sanitizeRichText(
      doc({ type: "image", attrs: { fileId: FILE } }, { type: "blockquote", content: [{ type: "image", attrs: { fileId: FILE } }] }),
    );
    expect(richTextFileIds(d)).toEqual([FILE]);
  });

  it("safeHref normalizes and refuses", () => {
    expect(safeHref(" https://deplanken.be ")).toBe("https://deplanken.be/");
    expect(safeHref(42)).toBeNull();
  });
});
