import type { Locale } from "@/core/locale";
import { Layout, mailBrand } from "./components";
import { type EmailData, type EmailTemplate, emailTranslator, type Template, templates } from "./templates";

export type RenderedEmail = { subject: string; html: string; text: string };

/**
 * Renders a mail in one language: subject, HTML and a plain-text version. react-dom/server is imported when called:
 * Next.js refuses a static import of it in the app (the API shows previews), and the worker loads it once anyway.
 */
export async function renderEmail<T extends EmailTemplate>(
  template: T,
  data: EmailData<T>,
  options: {
    locale: Locale;
    organizationName: string;
    appUrl: string;
    /** The organization's own colour, if any. */ brandColor?: string | null;
    /** Someone reads the replies: only then may a mail ask for one. */ canReply?: boolean;
  },
): Promise<RenderedEmail> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const t = emailTranslator(options.locale);
  const brand = mailBrand(options.brandColor);
  const { locale, organizationName, appUrl, canReply = false } = options;
  const ctx = { t, locale, data, organizationName, appUrl, brand, canReply };
  // TS cannot narrow templates[T] by itself; the signature already ties data to the template.
  const tpl = templates[template] as unknown as Template<EmailData<T>>;
  const subject = tpl.subject(ctx);

  const html =
    "<!DOCTYPE html>" +
    renderToStaticMarkup(
      <Layout
        lang={options.locale}
        title={subject}
        preview={tpl.preview(ctx)}
        organizationName={options.organizationName}
        footer={t("footer", { organization: options.organizationName })}
        brand={brand}
      >
        {tpl.body(ctx)}
      </Layout>,
    );

  return { subject, html, text: htmlToText(html) };
}

// Plain-text version of a rendered mail (multipart/alternative): some clients and spam
// filters want one. Only handles the markup our own components produce (./components.tsx).

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'", "#39": "'", nbsp: " " };

function stripTags(html: string): string {
  let previous: string;
  do {
    previous = html;
    html = html.replace(/<[^>]+>/g, "");
  } while (html !== previous);
  return html;
}

export function htmlToText(html: string): string {
  return stripTags(
    html
      .replace(/<head[\s\S]*?<\/head>/gi, "")
      .replace(/<div data-preview=""[\s\S]*?<\/div>/gi, "")
      // Buttons and links keep their URL, since a plain-text mail cannot hide it.
      .replace(/<a [^>]*href="([^"]*)"[^>]*data-button=""[^>]*>([\s\S]*?)<\/a>/gi, "$2: $1")
      .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, label: string) =>
        label === href ? href : `${label} (${href})`,
      )
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|h[1-6]|td)>/gi, "\n\n"),
  )
    .replace(/&(#x27|#39|amp|lt|gt|quot|nbsp);/g, (entity, name: string) => ENTITIES[name] ?? entity)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
