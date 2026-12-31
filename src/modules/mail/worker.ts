import { eq, sql } from "drizzle-orm";
import { createTransport, type Transporter } from "nodemailer";
import type { JobResult, JobWithMetadata, PgBoss } from "pg-boss";
import { db } from "@/db";
import { emailLog } from "@/db/schema";
import { env } from "@/env";
import { logger } from "@/server/logger";
import type { Locale } from "@/core/locale";
import { displayName, getOrganization, organizationName } from "@/modules/organization";
import { EMAIL_QUEUE } from "@/server/queue";
// Straight from the file: the orders barrel would load checkout, holds and the rest into the worker.
import { renderTicketPdf } from "@/modules/orders/ticket-pdf";
import { renderEmail } from "./render";
import { type EmailJob, EmailJobSchema, openEmailData } from "./send";
import { isEmailTemplate, parseEmailData } from "./templates";
import { processState } from "@/server/process-state";

// Processing side of mail: render and send over SMTP (design doc 02 §2.11). Runs in the worker.

const state = processState("mail.transport", () => ({ transport: undefined as Transporter | undefined }));

/** Longest error text kept in email_log (SMTP errors can echo whole server responses). */
const MAX_ERROR_LENGTH = 2000;

/**
 * SMTP from SMTP_URL, e.g. smtp://user:pass@host:587 or smtps://… (dev: Mailpit).
 * Plain smtp:// to another machine must upgrade with STARTTLS: mails carry one-time links.
 */
function mailTransport(): Transporter {
  const url = env().SMTP_URL;
  // Timeouts: a mail server that stops answering must not hold a job (and the queue) forever.
  state.transport ??= createTransport({
    url,
    requireTLS: needsStartTls(url, env().SMTP_ALLOW_PLAIN),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return state.transport;
}

/** Closes the SMTP connection (shutdown). */
export function closeMailTransport(): void {
  state.transport?.close();
  state.transport = undefined;
}

/** smtp:// to anything but this machine (Mailpit in development); `allowPlain` (SMTP_ALLOW_PLAIN) is for a test mail catcher on a private network. */
export function needsStartTls(smtpUrl: string, allowPlain = false): boolean {
  const { protocol, hostname } = new URL(smtpUrl);
  return !allowPlain && protocol === "smtp:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/**
 * The sender: the organization's name with the address of MAIL_FROM (SPF and DKIM are set up for that one).
 * Name and address apart, so nodemailer escapes the name.
 */
export function mailSender(mailFrom: string, org: Parameters<typeof organizationName>[0] | null, locale: Locale) {
  if (!org) return mailFrom;
  return { name: organizationName(org, locale), address: /<([^<>]+)>\s*$/.exec(mailFrom)?.[1] ?? mailFrom.trim() };
}

/**
 * Sends one queued mail and records the outcome in email_log. Throws on failure so pg-boss
 * retries; `lastAttempt` marks the log as failed instead of queued.
 */
export async function deliverEmail(job: EmailJob, options: { transport: Transporter; lastAttempt: boolean }) {
  const [log] = await db().select().from(emailLog).where(eq(emailLog.id, job.logId));
  if (!log) throw new Error(`email_log ${job.logId} not found`);
  if (log.status === "sent" || log.status === "sent_unlogged") return; // already done (job delivered twice)

  const giveUp = (reason: string) =>
    db()
      .update(emailLog)
      .set({ status: "failed", attempts: sql`${emailLog.attempts} + 1`, error: reason.slice(0, MAX_ERROR_LENGTH) })
      .where(eq(emailLog.id, log.id));

  // A job that does not fit its template (queued by an older version, or tampered with) will
  // not fit on the next attempt either: failed at once, no retries.
  const template = log.template;
  let data;
  try {
    if (!isEmailTemplate(template)) throw new Error(`unknown mail template "${template}"`);
    data = parseEmailData(template, openEmailData(job));
  } catch (err) {
    logger.error({ err, logId: log.id }, "mail job does not fit its template");
    await giveUp(`invalid job: ${String(err)}`);
    return;
  }

  let info;
  try {
    const org = await getOrganization();
    const mail = await renderEmail(template, data, {
      locale: log.locale,
      organizationName: displayName(org, log.locale),
      appUrl: env().APP_URL,
      brandColor: org?.brandColor,
      canReply: !!org?.contactEmail,
    });
    // The tickets are drawn now, not when the mail was queued: the PDF always shows the tickets as they are.
    const attachments = template === "orderConfirmed" ? await ticketAttachment((data as { token: string }).token) : undefined;
    if (attachments === null) {
      // Cancelled since the mail was queued: the tickets do not come back, so another attempt has no use.
      logger.warn({ logId: log.id }, "confirmation mail not sent: the order has no tickets any more");
      await giveUp("the order has no tickets any more");
      return;
    }
    info = await options.transport.sendMail({
      from: mailSender(env().MAIL_FROM, org, log.locale),
      replyTo: org?.contactEmail ?? undefined,
      to: log.toEmail,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      attachments,
    });
  } catch (err) {
    await db()
      .update(emailLog)
      .set({
        status: options.lastAttempt ? "failed" : "queued",
        attempts: sql`${emailLog.attempts} + 1`,
        error: String(err).slice(0, MAX_ERROR_LENGTH),
      })
      .where(eq(emailLog.id, log.id));
    throw err;
  }

  // The mail is out. Failing to write that down must not send it again: no retry, only the log tells. A row left
  // "queued" would pin /health/worker at mail_late forever (health.ts counts queued rows), so one more write
  // marks it sent_unlogged — sent, but the log could not record it. That write can fail too (database down);
  // then nothing more can be done from here: the row is stuck queued, and the health endpoint is down with it.
  for (let attempt = 0; ; attempt++) {
    try {
      await db()
        .update(emailLog)
        .set(
          attempt === 0
            ? {
                status: "sent",
                attempts: sql`${emailLog.attempts} + 1`,
                providerMessageId: info.messageId,
                error: null,
                sentAt: new Date(),
              }
            : {
                status: "sent_unlogged",
                attempts: sql`${emailLog.attempts} + 1`,
                providerMessageId: info.messageId,
                error: "sent, but this log row could not be updated to sent",
                sentAt: new Date(),
              },
        )
        .where(eq(emailLog.id, log.id));
      if (attempt > 0) logger.error({ logId: log.id, messageId: info.messageId }, "mail marked sent_unlogged after the sent-update failed");
      return;
    } catch (err) {
      if (attempt === 0) {
        logger.error(
          { err, logId: log.id, messageId: info.messageId },
          "mail sent, but email_log could not be marked sent, retrying as sent_unlogged",
        );
        await new Promise((r) => setTimeout(r, 1000));
      } else {
        logger.error({ err, logId: log.id, messageId: info.messageId }, "mail sent, but email_log could not be marked at all");
        return;
      }
    }
  }
}

/** Null when the order has no valid tickets: its mail is not worth sending without them. */
async function ticketAttachment(token: string) {
  const file = await renderTicketPdf(token);
  if (!file) return null;
  return [{ filename: file.filename, content: file.pdf, contentType: "application/pdf" }];
}

/**
 * Mails per fetch. With the defaults pg-boss takes one job and then waits 2 s, about one mail per 2 s: after a
 * sale of a few hundred orders the last buyer waited hours for their tickets (scripts/load). A full batch
 * fetches the next one at once.
 */
const MAIL_BATCH = 10;

export async function registerEmailWorker(boss: PgBoss): Promise<void> {
  await boss.work(
    EMAIL_QUEUE,
    { includeMetadata: true, batchSize: MAIL_BATCH, burstWhenBatchFull: true, perJobResults: true },
    async (jobs: JobWithMetadata<EmailJob>[]) => {
      const results: JobResult[] = [];
      // One at a time: the ticket PDFs are drawn one at a time anyway (render-pdf.ts), and the SMTP server
      // is not flooded. Each job settles on its own, so one failing mail does not send the others again.
      for (const job of jobs) {
        const envelope = EmailJobSchema.safeParse(job.data);
        if (!envelope.success) {
          // Nothing to retry and no log row to mark: only the log tells.
          logger.error({ jobId: job.id, err: envelope.error }, "mail job without a valid envelope, dropped");
          results.push({ id: job.id, status: "completed" });
          continue;
        }
        const lastAttempt = job.retryCount >= job.retryLimit;
        try {
          await deliverEmail(envelope.data, { transport: mailTransport(), lastAttempt });
          results.push({ id: job.id, status: "completed" });
        } catch (err) {
          logger.warn({ err, logId: job.data.logId, attempt: job.retryCount + 1, lastAttempt }, "mail not sent");
          results.push({ id: job.id, status: "failed", output: { error: String(err) } });
        }
      }
      return results;
    },
  );
}
