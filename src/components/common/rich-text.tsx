import type { ReactNode } from "react";
import type { RichDoc, RichMark, RichNode } from "@/core/rich-text";
import type { FileView } from "@/modules/files";

// Shows rich text from sanitizeRichText() (src/core/rich-text.ts) as plain React elements:
// no raw HTML, so nothing the author typed can run. Images come from `images` by file id;
// a file that no longer exists is left out.

function withMarks(text: ReactNode, marks: RichMark[] | undefined, key: number): ReactNode {
  return (marks ?? []).reduce<ReactNode>((inner, mark) => {
    if (mark.type === "bold") return <strong key={key}>{inner}</strong>;
    if (mark.type === "italic") return <em key={key}>{inner}</em>;
    const external = !mark.attrs.href.startsWith("mailto:");
    return (
      <a key={key} href={mark.attrs.href} {...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}>
        {inner}
      </a>
    );
  }, text);
}

function render(node: RichNode, key: number, images: Record<string, FileView>): ReactNode {
  const children = () => ("content" in node ? node.content?.map((c, i) => render(c, i, images)) : null);
  switch (node.type) {
    case "doc":
      return children();
    case "text":
      return withMarks(node.text, node.marks, key);
    case "hardBreak":
      return <br key={key} />;
    case "horizontalRule":
      return <hr key={key} />;
    case "paragraph":
      return <p key={key}>{children()}</p>;
    case "heading":
      return node.attrs.level === 3 ? <h3 key={key}>{children()}</h3> : <h2 key={key}>{children()}</h2>;
    case "bulletList":
      return <ul key={key}>{children()}</ul>;
    case "orderedList":
      return (
        <ol key={key} start={node.attrs?.start}>
          {children()}
        </ol>
      );
    case "listItem":
      return <li key={key}>{children()}</li>;
    case "blockquote":
      return <blockquote key={key}>{children()}</blockquote>;
    case "image": {
      const file = images[node.attrs.fileId];
      if (!file) return null;
      return (
        <figure key={key}>
          {/* Already resized WebP from /media; next/image would only resize it again. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={file.url}
            srcSet={file.variants.map((v) => `${v.url} ${v.width}w`).join(", ")}
            sizes="(min-width: 48rem) 42rem, 100vw"
            width={file.width}
            height={file.height}
            alt={node.attrs.alt}
            loading="lazy"
          />
        </figure>
      );
    }
  }
}

export function RichText({ doc, images, className }: { doc: RichDoc; images: Record<string, FileView>; className?: string }) {
  return <div className={className}>{render(doc, 0, images)}</div>;
}
