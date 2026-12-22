import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Locale } from "@/core/locale";
import { db, type Tx, one } from "@/db";
import { seal, unseal } from "@/server/seal";
import { emailLog } from "@/db/schema";
import { EMAIL_QUEUE, inTransaction, queue } from "@/server/queue";
import { type EmailData, type EmailTemplate, parseEmailData } from "./templates";

// Sending side of mail: callers only queue (design doc 02 §2.11: never send during a request).
// Free of rendering and SMTP so the Next.js bundle stays small; those live in ./worker.ts.

/**
 * What pg-boss stores: the email_log row, and the template data sealed (see seal below).
 * The data can hold one-time links (password reset, invite) whose tokens the database
 * otherwise only keeps hashed.
 */
export const EmailJobSchema = z.object({ logId: z.uuid(), sealed: z.string().min(1) });
export type EmailJob = z.infer<typeof EmailJobSchema>;

// Sealing lives in src/server/seal.ts; re-exported here for the callers and tests that always had it from here.
export { seal, unseal };

const PURPOSE = "mail-job";
export const sealEmailData = (data: unknown) => seal(data, PURPOSE);
export const openEmailData = (job: EmailJob) => unseal(job.sealed, PURPOSE);

/** What a mail is about and who sent it again, kept on its email_log row (design doc 03 §email_log). */
export type EmailLinks = { orderId?: string; userId?: string; resentFromId?: string; sentByUserId?: string | null };

/** Stands in for a secret in the kept data: a preview shows the mail, never a working link. */
export const HIDDEN_SECRET = "hidden";

/** The template data as kept for a preview: the same, with the `token` of a link hidden. */
export const previewDataOf = (data: unknown): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(data as Record<string, unknown>).map(([key, value]) => [
      key,
      key === "token" && value !== undefined ? HIDDEN_SECRET : value,
    ]),
  );

/**
 * Logs the mail as queued and hands it to the worker. Returns the email_log id.
 *
 * Pass the transaction of the change the mail is about (an invite, an order): the mail then
 * goes out exactly when that change commits, never for a change that rolled back, and is
 * never missing for one that committed.
 */
export async function queueEmail<T extends EmailTemplate>(
  mail: { to: string; template: T; locale: Locale; data: EmailData<T> } & EmailLinks,
  tx?: Tx,
): Promise<string> {
  // A mistake in the caller fails here, in the request, not later in the worker.
  const data = parseEmailData(mail.template, mail.data);
  const job = (logId: string) => ({ logId, sealed: sealEmailData(data) }) satisfies EmailJob;
  const row = {
    toEmail: mail.to,
    template: mail.template,
    locale: mail.locale,
    orderId: mail.orderId,
    userId: mail.userId,
    resentFromId: mail.resentFromId,
    sentByUserId: mail.sentByUserId,
    previewData: previewDataOf(data),
  };
  const boss = await queue();
  if (tx) {
    const { id } = one(await tx.insert(emailLog).values(row).returning({ id: emailLog.id }));
    await boss.send(EMAIL_QUEUE, job(id), inTransaction(tx));
    return id;
  }

  const { id } = one(await db().insert(emailLog).values(row).returning({ id: emailLog.id }));
  try {
    await boss.send(EMAIL_QUEUE, job(id));
  } catch (err) {
    await db()
      .update(emailLog)
      .set({ status: "failed", error: `not queued: ${String(err)}` })
      .where(eq(emailLog.id, id));
    throw err;
  }
  return id;
}
