"use client";

import Image from "@tiptap/extension-image";
import { errorId, invalidProps, useApiAction, useProblemText } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { EditorContent, type Editor, type JSONContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  BoldIcon,
  Heading2Icon,
  Heading3Icon,
  ImagePlusIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  MinusIcon,
  QuoteIcon,
  Redo2Icon,
  Undo2Icon,
  UnlinkIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Section } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, PHOTO_ACCEPT } from "@/core/files";
import { LOCALE_NAMES, orderLocales, type Locale } from "@/core/locale";
import { safeHref, type RichNode } from "@/core/rich-text";
import { type Description } from "@/modules/events";
import { type FileView } from "@/modules/files";
import { apiRequest } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { BusyButton } from "@/components/common/busy-button";

// The event description per language (design doc 03 §event). The server keeps only what
// sanitizeRichText() allows, so the editor offers exactly that: no colors, fonts or HTML.

/** Images point to an upload by id; `src` only exists in the editor, to show it. */
const EventImage = Image.extend({
  addAttributes() {
    return { ...this.parent?.(), fileId: { default: null } };
  },
}).configure({ inline: false, allowBase64: false });

const extensions = [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    code: false,
    codeBlock: false,
    strike: false,
    underline: false,
    link: { openOnClick: false, autolink: true, protocols: ["http", "https", "mailto"], defaultProtocol: "https" },
  }),
  EventImage,
];

/** Stored documents have no image URLs: add them from the event's images. */
function withImageUrls(doc: RichNode | undefined, images: Record<string, FileView>): JSONContent | undefined {
  if (!doc) return undefined;
  const walk = (n: RichNode): JSONContent =>
    n.type === "image"
      ? { ...n, attrs: { ...n.attrs, src: images[n.attrs.fileId]?.url ?? "" } }
      : "content" in n && n.content
        ? { ...n, content: n.content.map(walk) }
        : n;
  return walk(doc);
}

type ToolbarItem = { key: string; label: string; icon: ReactNode; active?: boolean; disabled?: boolean; onClick: () => void };

/** The images of a document that have no description yet. */
function imagesWithoutAlt(doc: JSONContent): number {
  const own = doc.type === "image" && !String(doc.attrs?.alt ?? "").trim() ? 1 : 0;
  return own + (doc.content ?? []).reduce((n, child) => n + imagesWithoutAlt(child), 0);
}

/**
 * The formatting buttons as one Tab stop (WAI-ARIA toolbar): the arrow keys, Home and End move between them, and Tab
 * goes on to the text. The button that last had the focus keeps the stop.
 */
function Toolbar({
  editor,
  onUpload,
  uploading,
  describeImage,
}: {
  editor: Editor;
  onUpload: () => void;
  uploading: boolean;
  /** Changes after an image was inserted: the focus then goes to its description field. */
  describeImage: number;
}) {
  const t = useTranslations("events.descriptionEditor");
  const [linking, setLinking] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [current, setCurrent] = useState("h2");
  const altInput = useRef<HTMLInputElement>(null);
  const described = useRef(describeImage);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      link: e.isActive("link"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      image: e.isActive("image"),
      alt: (e.getAttributes("image").alt as string | undefined) ?? "",
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();

  // A new image is selected; once its description field shows, the focus goes there.
  useEffect(() => {
    if (describeImage === described.current || !state.image) return;
    described.current = describeImage;
    altInput.current?.focus();
  }, [describeImage, state.image]);

  function applyLink() {
    const href = safeHref(linking?.includes(":") ? linking : `https://${linking}`);
    if (!href) return setLinkInvalid(true);
    chain().extendMarkRange("link").setLink({ href }).run();
    setLinking(null);
  }

  /** Closes the link form without a link: back to the text, where the cursor was. */
  function cancelLink() {
    setLinking(null);
    setLinkInvalid(false);
    editor.commands.focus();
  }

  const items: ToolbarItem[] = [
    { key: "h2", label: t("h2"), icon: <Heading2Icon />, active: state.h2, onClick: () => chain().toggleHeading({ level: 2 }).run() },
    { key: "h3", label: t("h3"), icon: <Heading3Icon />, active: state.h3, onClick: () => chain().toggleHeading({ level: 3 }).run() },
    { key: "bold", label: t("bold"), icon: <BoldIcon />, active: state.bold, onClick: () => chain().toggleBold().run() },
    { key: "italic", label: t("italic"), icon: <ItalicIcon />, active: state.italic, onClick: () => chain().toggleItalic().run() },
    state.link
      ? {
          key: "link",
          label: t("unlink"),
          icon: <UnlinkIcon />,
          active: true,
          onClick: () => chain().extendMarkRange("link").unsetLink().run(),
        }
      : { key: "link", label: t("link"), icon: <LinkIcon />, onClick: () => setLinking("") },
    { key: "bullet", label: t("bulletList"), icon: <ListIcon />, active: state.bullet, onClick: () => chain().toggleBulletList().run() },
    {
      key: "ordered",
      label: t("orderedList"),
      icon: <ListOrderedIcon />,
      active: state.ordered,
      onClick: () => chain().toggleOrderedList().run(),
    },
    { key: "quote", label: t("quote"), icon: <QuoteIcon />, active: state.quote, onClick: () => chain().toggleBlockquote().run() },
    { key: "rule", label: t("rule"), icon: <MinusIcon />, onClick: () => chain().setHorizontalRule().run() },
    { key: "image", label: t("image"), icon: <ImagePlusIcon />, disabled: uploading, onClick: onUpload },
    { key: "undo", label: t("undo"), icon: <Undo2Icon />, disabled: !state.canUndo, onClick: () => chain().undo().run() },
    { key: "redo", label: t("redo"), icon: <Redo2Icon />, disabled: !state.canRedo, onClick: () => chain().redo().run() },
  ];
  const usable = items.filter((item) => !item.disabled);
  // The Tab stop: the last focused button, or the first usable one when that one is disabled now.
  const stop = usable.some((item) => item.key === current) ? current : usable[0]?.key;

  function move(e: KeyboardEvent<HTMLDivElement>) {
    const at = usable.findIndex((item) => item.key === stop);
    const to =
      e.key === "ArrowRight"
        ? (at + 1) % usable.length
        : e.key === "ArrowLeft"
          ? (at - 1 + usable.length) % usable.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? usable.length - 1
              : null;
    if (to === null || !usable[to]) return;
    e.preventDefault();
    setCurrent(usable[to].key);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-item="${usable[to].key}"]`)?.focus();
  }

  return (
    <div className="space-y-2 border-b p-1">
      <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label={t("toolbar")} onKeyDown={move}>
        {items.map((item) => (
          <span key={item.key} className="contents">
            {item.key === "undo" && <span className="mx-1 h-5 w-px bg-border" aria-hidden />}
            <Button
              type="button"
              variant={item.active ? "secondary" : "ghost"}
              size="icon"
              data-item={item.key}
              tabIndex={item.key === stop ? 0 : -1}
              aria-label={item.label}
              aria-pressed={item.active}
              title={item.label}
              disabled={item.disabled}
              onMouseDown={(e) => e.preventDefault()}
              onFocus={() => setCurrent(item.key)}
              onClick={item.onClick}
            >
              {item.icon}
            </Button>
          </span>
        ))}
      </div>
      {linking !== null && (
        <form
          className="flex flex-wrap items-center gap-2 px-1"
          onSubmit={(e) => {
            e.preventDefault();
            applyLink();
          }}
        >
          <Input
            autoFocus
            value={linking}
            onChange={(e) => {
              setLinking(e.target.value);
              setLinkInvalid(false);
            }}
            {...invalidProps(`link-${editor.instanceId}`, linkInvalid ? t("linkInvalid") : null)}
            placeholder="https://"
            aria-label={t("linkAddress")}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              cancelLink();
            }}
          />
          <Button type="submit" size="sm">
            {t("linkApply")}
          </Button>
          {linkInvalid && (
            <p id={errorId(`link-${editor.instanceId}`)} role="alert" className="w-full text-sm text-destructive">
              {t("linkInvalid")}
            </p>
          )}
        </form>
      )}
      {state.image && (
        <div className="space-y-1 px-1">
          <div className="flex items-center gap-2">
            <label htmlFor={`image-alt-${editor.instanceId}`} className="shrink-0 text-sm">
              {t("alt")}
            </label>
            <Input
              ref={altInput}
              id={`image-alt-${editor.instanceId}`}
              value={state.alt}
              maxLength={300}
              placeholder={t("altPlaceholder")}
              aria-describedby={`image-alt-hint-${editor.instanceId}`}
              onChange={(e) => editor.chain().updateAttributes("image", { alt: e.target.value }).run()}
              // Enter or Escape: done, back to the text after the image.
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== "Escape") return;
                e.preventDefault();
                editor.chain().focus(editor.state.selection.to).run();
              }}
            />
          </div>
          <p id={`image-alt-hint-${editor.instanceId}`} className="text-xs text-muted-foreground">
            {t("altHint")}
          </p>
        </div>
      )}
    </div>
  );
}

function LanguageEditor({
  locale,
  initial,
  hidden,
  onReady,
  onChange,
}: {
  locale: Locale;
  initial: JSONContent | undefined;
  hidden: boolean;
  onReady: (editor: Editor) => void;
  onChange: () => void;
}) {
  const t = useTranslations("events.descriptionEditor");
  const problemText = useProblemText();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [describeImage, setDescribeImage] = useState(0);
  const editor = useEditor({
    extensions,
    content: initial ?? "",
    // Rendered on the client only: avoids a hydration mismatch with the server.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "rich-text min-h-48 px-4 py-3 outline-none",
        lang: locale,
        "aria-label": t("editorLabel", { language: LOCALE_NAMES[locale] }),
      },
    },
    onCreate: ({ editor: e }) => onReady(e),
    onUpdate: onChange,
  });

  async function upload(file: File) {
    if (!editor) return;
    setError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(t("tooLarge", { mb: MAX_UPLOAD_MB }));
      return;
    }
    setUploading(true);
    const form = new FormData();
    form.append("purpose", "image");
    form.append("file", file);
    const result = await apiRequest("POST", "/files", { body: form });
    setUploading(false);
    if (!result.ok) {
      const { code } = result.problem;
      setError(
        code === "unsupported_file_type"
          ? t("unsupported")
          : code === "payload_too_large"
            ? t("tooLarge", { mb: MAX_UPLOAD_MB })
            : problemText(result.problem),
      );
      return;
    }
    const fileId = result.data.id;
    editor
      .chain()
      .focus()
      .insertContent({ type: "image", attrs: { src: result.data.url, fileId, alt: "" } })
      .run();
    // Select it, so its description field shows, and send the focus there: an image without one says nothing to
    // whoever cannot see it.
    let at: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "image" && node.attrs.fileId === fileId) at = pos;
    });
    if (at !== null) editor.chain().setNodeSelection(at).run();
    setDescribeImage((n) => n + 1);
  }

  return (
    <div hidden={hidden} className="space-y-2">
      <div className="rounded-md border bg-card focus-within:ring-3 focus-within:ring-ring/50">
        {editor && <Toolbar editor={editor} uploading={uploading} onUpload={() => input.current?.click()} describeImage={describeImage} />}
        <EditorContent editor={editor} />
      </div>
      <input
        ref={input}
        type="file"
        accept={PHOTO_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
      {/* Always on the page, so a screen reader reads the text when it comes. */}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {uploading ? t("uploading") : ""}
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

export function DescriptionEditor({
  eventId,
  description,
  images,
  locales,
  defaultLocale,
}: {
  eventId: string;
  description: Description;
  images: Record<string, FileView>;
  locales: readonly Locale[];
  defaultLocale: Locale;
}) {
  const t = useTranslations("events.descriptionEditor");
  const ordered = orderLocales({ locales, defaultLocale });
  const [active, setActive] = useState<Locale>(defaultLocale);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [withoutAlt, setWithoutAlt] = useState(0);
  const editors = useRef(new Map<Locale, Editor>());
  const { run, pending, error } = useApiAction();
  useUnsavedGuard(dirty || pending);

  async function save() {
    setSaved(false);
    // Cleared before sending: what is typed while the answer is on its way is unsaved again.
    setDirty(false);
    const body = Object.fromEntries([...editors.current].map(([l, e]) => [l, e.isEmpty ? null : e.getJSON()]));
    if (await run(() => apiRequest("PATCH", "/events/{id}", { params: { id: eventId }, body: { description: body } }))) {
      setSaved(true);
      setWithoutAlt([...editors.current.values()].reduce((n, e) => n + imagesWithoutAlt(e.getJSON()), 0));
    } else setDirty(true);
  }

  return (
    <Section title={t("title")} description={t("sectionDescription")}>
      <div className="space-y-3">
        {ordered.length > 1 && (
          <div className="flex gap-1" role="group" aria-label={t("languages")}>
            {ordered.map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={active === l}
                onClick={() => setActive(l)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm",
                  active === l ? "bg-secondary font-medium text-secondary-foreground" : "text-muted-foreground hover:bg-muted",
                )}
              >
                {LOCALE_NAMES[l]}
                {l !== defaultLocale && !description[l] && <span className="ml-1 text-xs">({t("fallback")})</span>}
              </button>
            ))}
          </div>
        )}
        {ordered.map((l) => (
          <LanguageEditor
            key={l}
            locale={l}
            initial={withImageUrls(description[l], images)}
            hidden={active !== l}
            onReady={(e) => editors.current.set(l, e)}
            onChange={() => {
              setDirty(true);
              setSaved(false);
            }}
          />
        ))}
        {active !== defaultLocale && (
          <p className="text-sm text-muted-foreground">{t("fallbackHint", { language: LOCALE_NAMES[defaultLocale] })}</p>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {/* A status region (Alert without destructive): read out when it appears. */}
        {saved && !dirty && !error && (
          <Alert>
            <AlertDescription>
              {t("saved")} {withoutAlt > 0 && t("savedWithoutAlt", { count: withoutAlt })}
            </AlertDescription>
          </Alert>
        )}
        <BusyButton type="button" pending={pending} disabled={!dirty} onClick={save}>
          {t("save")}
        </BusyButton>
      </div>
    </Section>
  );
}
