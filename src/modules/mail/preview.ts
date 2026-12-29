import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { emailLog } from "@/db/schema";
import { env } from "@/env";
import { displayName, getOrganization } from "@/modules/organization";
import { renderEmail } from "./render";
import { HIDDEN_SECRET } from "./send";
import { isEmailTemplate, parseEmailData } from "./templates";

// What a sent mail looked like, for staff (design doc 03 §email_log): rendered again from the data kept without its
// secrets. A link that needed one points nowhere.

const HIDDEN_LINK = new RegExp(`href="[^"]*${HIDDEN_SECRET}[^"]*"`, "g");

/**
 * The mail of this email_log row (about `orderId`), or null when there is none, nothing was kept for it (older mails)
 * or it no longer fits its template.
 */
export async function previewEmail(logId: string, orderId: string): Promise<{ subject: string; html: string } | null> {
  const [log] = await db()
    .select()
    .from(emailLog)
    .where(and(eq(emailLog.id, logId), eq(emailLog.orderId, orderId)));
  if (!log?.previewData || !isEmailTemplate(log.template)) return null;
  let data;
  try {
    data = parseEmailData(log.template, log.previewData);
  } catch {
    return null;
  }
  const org = await getOrganization();
  const mail = await renderEmail(log.template, data, {
    locale: log.locale,
    organizationName: displayName(org, log.locale),
    appUrl: env().APP_URL,
    brandColor: org?.brandColor,
    canReply: !!org?.contactEmail,
  });
  return { subject: mail.subject, html: mail.html.replace(HIDDEN_LINK, 'href="#"') };
}
