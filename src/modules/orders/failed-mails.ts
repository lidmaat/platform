import { sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { logger } from "@/server/logger";
import { resendConfirmation } from "./admin";

// Confirmations that did not go out (design doc 05 §5): the mail queue gives up after about three hours of trying
// (src/server/queue.ts), and then the buyer has no tickets. After an outage of the mail server staff send them all
// again in one go, instead of order by order.

/** Only recent failures: an older one was likely dealt with some other way (the buyer called, it was printed). */
export const FAILED_CONFIRMATION_DAYS = 14;
/** At most this many per click: a click after a long outage does not flood the mail server or the request. */
export const MAX_RESEND_AT_ONCE = 200;

/**
 * Confirmed orders whose last confirmation failed (none sent after it), newest failure first. Starts from the failed
 * mails, which the partial index `email_log_status_idx` keeps few.
 */
async function failedConfirmations(limit: number): Promise<{ id: string }[]> {
  const rows = await db().execute<{ id: string }>(sql`
    select o.id
    from email_log f
    join "order" o on o.id = f.order_id
    where f.status = 'failed'
      and f.template = 'orderConfirmed'
      and f.created_at > now() - make_interval(days => ${FAILED_CONFIRMATION_DAYS})
      and o.status = 'confirmed'
      and not exists (
        select 1 from email_log l
        where l.order_id = f.order_id and l.template = 'orderConfirmed' and (l.created_at, l.id) > (f.created_at, f.id)
      )
    order by f.created_at desc
    limit ${limit}`);
  return rows.rows;
}

/** How many confirmed orders are waiting for their tickets because the mail failed. */
export async function countFailedConfirmations(): Promise<number> {
  return (await failedConfirmations(MAX_RESEND_AT_ONCE + 1)).length;
}

/**
 * Sends every failed confirmation again (to the buyer's address), each like "send the tickets again" on the order:
 * the same mail log and audit entry. An order that changed meanwhile (cancelled) is skipped.
 */
export async function resendFailedConfirmations(actor: Actor): Promise<{ resent: number; skipped: number }> {
  let resent = 0;
  let skipped = 0;
  for (const { id } of await failedConfirmations(MAX_RESEND_AT_ONCE)) {
    try {
      await resendConfirmation(id, actor);
      resent++;
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      skipped++;
      logger.warn({ orderId: id, code: err.code }, "failed confirmation not sent again");
    }
  }
  return { resent, skipped };
}
