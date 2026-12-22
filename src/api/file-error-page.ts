import type { Context } from "hono";
import { createTranslator } from "use-intl/core";
import { type ErrorCode } from "@/core/errors";
import { DEFAULT_LOCALE, LOCALE_COOKIE, type Locale, LOCALES, negotiateLocale } from "@/core/locale";
import en from "@/i18n/messages/en.json";
import nl from "@/i18n/messages/nl.json";
import { getOrganization } from "@/modules/organization";
import type { ApiError } from "./problem";

// A file of the API (the tickets PDF, name cards, a guest list) is opened by a person in the browser: from the order
// page, from a mail, from the dashboard. When it cannot be made, they would see a problem as raw JSON. For such a
// visit the answer is a short page in their language instead, with a way to try again; scripts and the app's own
// fetch calls (which do not ask for HTML) keep getting the problem JSON.

const MESSAGES = { nl, en } as const;
const FILE_PATH = /\.(pdf|csv)$/;

/** Seconds a person waits before trying again when the server is busy. */
const RETRY_AFTER: Partial<Record<ErrorCode, number>> = { pdf_busy: 5, shutting_down: 5, too_many_requests: 60 };

/** Whether this request is a person opening a file link (a browser asks for HTML on a navigation). */
export function isFileVisit(c: Context): boolean {
  return c.req.method === "GET" && FILE_PATH.test(c.req.path) && (c.req.header("accept") ?? "").includes("text/html");
}

/** The language for the page: the visitor's choice (cookie, browser) among the organization's languages. */
async function pageLocale(c: Context): Promise<Locale> {
  const org = await getOrganization().catch(() => null);
  const cookie = new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`).exec(c.req.header("cookie") ?? "")?.[1];
  return negotiateLocale({
    cookie,
    acceptLanguage: c.req.header("accept-language"),
    enabled: org?.enabledLocales ?? LOCALES,
    fallback: org?.defaultLocale ?? DEFAULT_LOCALE,
  });
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** What to tell a person about this problem. */
function message(t: ReturnType<typeof createTranslator<typeof nl>>, error: ApiError): string {
  if (t.has(`errors.${error.code}` as never)) return t(`errors.${error.code}` as never, { value: "" } as never);
  if (error.code === "too_many_requests") return t("common.tooManyRequests");
  if (error.status === 401 || error.status === 403) return t("common.noAccess");
  return t("common.unexpectedError");
}

/** The problem as a short HTML page, with the same status (and Retry-After when waiting helps). */
export async function fileErrorPage(c: Context, error: ApiError): Promise<Response> {
  const locale = await pageLocale(c);
  const t = createTranslator({ locale, messages: MESSAGES[locale] });
  const retryAfter = RETRY_AFTER[error.code];
  // Only the path: the query never matters for a file, and this page is the visitor's own link anyway.
  const again = escape(c.req.path);
  const html = `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(t("fileError.title"))}</title>
</head>
<body style="margin:0;padding:48px 16px;background:#faf8f3;color:#1c1f24;font-family:'IBM Plex Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<main style="max-width:32rem;margin:0 auto">
<h1 style="font-size:1.5rem;margin:0 0 1rem">${escape(t("fileError.title"))}</h1>
<p style="margin:0 0 1.5rem;line-height:1.5">${escape(message(t, error))}</p>
${error.status >= 500 || error.status === 429 ? `<p><a href="${again}" style="display:inline-block;padding:.6rem 1.1rem;border-radius:6px;background:#0e5a66;color:#fff;font-weight:600;text-decoration:none">${escape(t("fileError.retry"))}</a></p>` : ""}
</main>
</body>
</html>`;
  return c.html(html, error.status, {
    "Cache-Control": "no-store",
    ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
  });
}
