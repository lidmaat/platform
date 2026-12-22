import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sanitizeRichText } from "@/core/rich-text";
import type { FileView } from "@/modules/files/view";
import { RichText } from "./rich-text";

const FILE = "0195f0c4-0000-7000-8000-000000000001";
const image: FileView = {
  id: FILE,
  purpose: "image",
  filename: "cast.jpg",
  width: 960,
  height: 640,
  url: "/media/abcdefghijklmnopqrstuv/960.webp",
  variants: [
    { width: 480, url: "/media/abcdefghijklmnopqrstuv/480.webp" },
    { width: 960, url: "/media/abcdefghijklmnopqrstuv/960.webp" },
  ],
};

const html = (input: unknown, images: Record<string, FileView> = {}) =>
  renderToStaticMarkup(<RichText doc={sanitizeRichText(input)!} images={images} />);

describe("RichText", () => {
  it("renders the structure as plain HTML", () => {
    const out = html(
      {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Info" }] },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Tickets", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://deplanken.be" } }] },
            ],
          },
          { type: "image", attrs: { fileId: FILE, alt: "De cast" } },
        ],
      },
      { [FILE]: image },
    );
    expect(out).toBe(
      '<div><h3>Info</h3><p><a href="https://deplanken.be/" target="_blank" rel="noopener noreferrer nofollow"><strong>Tickets</strong></a></p>' +
        '<figure><img src="/media/abcdefghijklmnopqrstuv/960.webp" srcSet="/media/abcdefghijklmnopqrstuv/480.webp 480w, /media/abcdefghijklmnopqrstuv/960.webp 960w" sizes="(min-width: 48rem) 42rem, 100vw" width="960" height="640" alt="De cast" loading="lazy"/></figure></div>',
    );
  });

  it("escapes text: what looks like HTML stays text", () => {
    const out = html({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: '<img src=x onerror="alert(1)">' }] }],
    });
    expect(out).toBe("<div><p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p></div>");
  });

  it("leaves out images whose file is gone", () => {
    expect(html({ type: "doc", content: [{ type: "image", attrs: { fileId: FILE, alt: "" } }] })).toBe("<div></div>");
  });
});
