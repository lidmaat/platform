import { sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { MAX_RESEND_AT_ONCE } from "@/core/constants";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { logger } from "@/server/logger";
import { resendConfirmation } from "./admin";
import { resendMoved } from "./performance-moved";

// Confirmations that did not go out (design doc 05 §5): the mail queue gives up after about three hours of trying
// (src/server/queue.ts), and then the buyer has no tickets. After an outage of the mail server staff send them all
// again in one go, instead of order by order. The mail about a moved performance (./performance-moved.ts) counts too: who
// misses it stands at a closed door.

/** Only recent failures: an older one was likely dealt with some other way (the buyer called, it was printed). */
const FAILED_CONFIRMATION_DAYS = 14;

type FailedMail = { orderId: string; logId: string; template: "orderConfirmed" | "performanceMoved" };

/**
 * Confirmed orders whose last confirmation (or last mail about a moved performance) failed, newest failure first. Starts from the failed
 * mails, which the partial index `email_log_status_idx` keeps few.
 */
async function failedConfirmations(limit: number): Promise<FailedMail[]> {
  const rows = await db().execute<FailedMail>(sql`
    select o.id as "orderId", f.id as "logId", f.template
    from email_log f
    join "order" o on o.id = f.order_id
    where f.status = 'failed'
      and f.template in ('orderConfirmed', 'performanceMoved')
      and f.created_at > now() - make_interval(days => ${FAILED_CONFIRMATION_DAYS})
      and o.status = 'confirmed'
      and not exists (
        select 1 from email_log l
        where l.order_id = f.order_id and l.template = f.template and (l.created_at, l.id) > (f.created_at, f.id)
          and l.preview_data->>'performanceId' is not distinct from f.preview_data->>'performanceId'
      )
    order by f.created_at desc
    limit ${limit}`);
  return rows.rows;
}

/** How many of those mails there are: buyers without their tickets, or who do not know that their date moved. */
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
  for (const { orderId, logId, template } of await failedConfirmations(MAX_RESEND_AT_ONCE)) {
    try {
      if (template === "performanceMoved") await resendMoved(logId, actor);
      else await resendConfirmation(orderId, actor);
      resent++;
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      skipped++;
      logger.warn({ orderId, code: err.code }, "failed mail not sent again");
    }
  }
  return { resent, skipped };
}
