// Rich text written in the admin (TipTap JSON), e.g. an event description (design doc 02 §2.21).
// Everything that reaches the database passes through sanitizeRichText(): a whitelist of
// nodes, marks and attributes. Unknown parts are dropped, links only to web and mail
// addresses, images only as a reference to an uploaded file (never a URL).

export type RichMark = { type: "bold" } | { type: "italic" } | { type: "link"; attrs: { href: string } };

export type RichNode =
  | { type: "doc"; content: RichNode[] }
  | { type: "paragraph"; content?: RichNode[] }
  | { type: "heading"; attrs: { level: 2 | 3 }; content?: RichNode[] }
  | { type: "bulletList"; content: RichNode[] }
  | { type: "orderedList"; attrs?: { start: number }; content: RichNode[] }
  | { type: "listItem"; content: RichNode[] }
  | { type: "blockquote"; content: RichNode[] }
  | { type: "horizontalRule" }
  | { type: "hardBreak" }
  | { type: "image"; attrs: { fileId: string; alt: string } }
  | { type: "text"; text: string; marks?: RichMark[] };

export type RichDoc = Extract<RichNode, { type: "doc" }>;

const MAX_NODES = 5000;
const MAX_DEPTH = 12;
const MAX_TEXT = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** http(s) and mailto only; anything else (javascript:, data:, relative) is not a link. */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value.trim());
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function marks(input: unknown): RichMark[] {
  if (!Array.isArray(input)) return [];
  const out: RichMark[] = [];
  for (const m of input) {
    if (!isObject(m) || out.some((o) => o.type === m.type)) continue;
    if (m.type === "bold" || m.type === "italic") out.push({ type: m.type });
    if (m.type === "link") {
      const href = isObject(m.attrs) ? safeHref(m.attrs.href) : null;
      if (href) out.push({ type: "link", attrs: { href } });
    }
  }
  return out;
}

type Budget = { nodes: number };

/** One node, cleaned; null to drop it. Block nodes keep only allowed children. */
function node(input: unknown, depth: number, budget: Budget): RichNode | null {
  if (!isObject(input) || depth > MAX_DEPTH || ++budget.nodes > MAX_NODES) return null;
  const children = (allowed: (n: RichNode) => boolean) =>
    (Array.isArray(input.content) ? input.content : [])
      .map((c) => node(c, depth + 1, budget))
      .filter((c): c is RichNode => c !== null && allowed(c));
  const inline = (n: RichNode) => n.type === "text" || n.type === "hardBreak";
  const block = (n: RichNode) => !inline(n) && n.type !== "listItem" && n.type !== "doc";

  switch (input.type) {
    case "text": {
      if (typeof input.text !== "string" || input.text.length === 0) return null;
      const m = marks(input.marks);
      return { type: "text", text: input.text.slice(0, MAX_TEXT), ...(m.length ? { marks: m } : {}) };
    }
    case "hardBreak":
    case "horizontalRule":
      return { type: input.type };
    case "paragraph": {
      const content = children(inline);
      return content.length ? { type: "paragraph", content } : { type: "paragraph" };
    }
    case "heading": {
      const level = isObject(input.attrs) && input.attrs.level === 3 ? 3 : 2;
      const content = children(inline);
      return content.length ? { type: "heading", attrs: { level }, content } : { type: "heading", attrs: { level } };
    }
    case "bulletList":
    case "orderedList": {
      const content = children((n) => n.type === "listItem");
      if (!content.length) return null;
      const start = isObject(input.attrs) && Number.isInteger(input.attrs.start) ? Number(input.attrs.start) : 1;
      if (input.type === "orderedList" && start > 1) return { type: "orderedList", attrs: { start: Math.min(start, 10_000) }, content };
      return { type: input.type, content };
    }
    case "listItem":
    case "blockquote": {
      const content = children(block);
      return content.length ? { type: input.type, content } : null;
    }
    case "image": {
      const attrs = isObject(input.attrs) ? input.attrs : {};
      if (typeof attrs.fileId !== "string" || !UUID.test(attrs.fileId)) return null;
      const alt = typeof attrs.alt === "string" ? attrs.alt.trim().slice(0, 300) : "";
      return { type: "image", attrs: { fileId: attrs.fileId.toLowerCase(), alt } };
    }
    default:
      return null;
  }
}

/** A clean document, or null when the input is not a document. */
export function sanitizeRichText(input: unknown): RichDoc | null {
  if (!isObject(input) || input.type !== "doc") return null;
  const budget = { nodes: 0 };
  const content = (Array.isArray(input.content) ? input.content : [])
    .map((c) => node(c, 1, budget))
    .filter((c): c is RichNode => c !== null && c.type !== "text" && c.type !== "hardBreak" && c.type !== "listItem");
  return { type: "doc", content };
}

/** No text and no images: nothing to show. */
export function isEmptyRichText(doc: RichDoc | null | undefined): boolean {
  const filled = (n: RichNode): boolean =>
    n.type === "image" ||
    n.type === "horizontalRule" ||
    (n.type === "text" && n.text.trim() !== "") ||
    ("content" in n && !!n.content?.some(filled));
  return !doc || !doc.content.some(filled);
}

/** Every uploaded file a document refers to (for the file cleanup and to check them). */
export function richTextFileIds(doc: RichDoc | null | undefined): string[] {
  const ids = new Set<string>();
  const walk = (n: RichNode) => {
    if (n.type === "image") ids.add(n.attrs.fileId);
    if ("content" in n) n.content?.forEach(walk);
  };
  if (doc) walk(doc);
  return [...ids];
}
