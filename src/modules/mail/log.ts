import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { db, type Reader } from "@/db";
import { emailLog, user } from "@/db/schema";

// The mail log as staff read it (design doc 03 §email_log): what went to whom about an order, and how long it is kept.

/** Rows older than this are removed every night (design doc 03 §email_log). */
export const EMAIL_LOG_RETENTION_DAYS = 2 * 365;

export type MailRow = {
  id: string;
  template: string;
  toEmail: string;
  status: "queued" | "sent" | "sent_unlogged" | "failed";
  error: string | null;
  createdAt: Date;
  sentAt: Date | null;
  /** Sent again by a staff member: who (null when their account is gone) and which mail it repeats. */
  resentFromId: string | null;
  sentBy: string | null;
  hasPreview: boolean;
};

/** The mails about an order, oldest first. */
export async function listOrderMails(orderId: string): Promise<MailRow[]> {
  const rows = await db()
    .select({
      id: emailLog.id,
      template: emailLog.template,
      toEmail: emailLog.toEmail,
      status: emailLog.status,
      error: emailLog.error,
      createdAt: emailLog.createdAt,
      sentAt: emailLog.sentAt,
      resentFromId: emailLog.resentFromId,
      sentBy: user.name,
      hasPreview: sql<boolean>`${emailLog.previewData} is not null`,
    })
    .from(emailLog)
    .leftJoin(user, eq(user.id, emailLog.sentByUserId))
    .where(eq(emailLog.orderId, orderId))
    .orderBy(asc(emailLog.createdAt), asc(emailLog.id));
  return rows;
}

/** The first mail of this template about the order that was not itself sent again: the one a mail sent again repeats. */
export async function originalOrderMail(orderId: string, template: string, q: Reader = db()): Promise<string | null> {
  const [row] = await q
    .select({ id: emailLog.id })
    .from(emailLog)
    .where(and(eq(emailLog.orderId, orderId), eq(emailLog.template, template), isNull(emailLog.resentFromId)))
    .orderBy(asc(emailLog.createdAt), asc(emailLog.id))
    .limit(1);
  return row?.id ?? null;
}

/** Removes mail log rows past their retention; returns how many. */
export async function deleteOldMailLogs(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - EMAIL_LOG_RETENTION_DAYS * 24 * 3600_000);
  const gone = await db().delete(emailLog).where(lt(emailLog.createdAt, cutoff)).returning({ id: emailLog.id });
  return gone.length;
}
