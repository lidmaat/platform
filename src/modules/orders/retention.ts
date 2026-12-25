import { and, eq, inArray, isNotNull, isNull, lt, notExists, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailLog, order, orderLine, payment, performanceSeat } from "@/db/schema";

// How long what never became a sale is kept (design doc 03 §order, AVG: storage limitation). A nightly job
// runs it. Confirmed orders stay, also when cancelled later: they are the books.

/** A basket that ran out before checkout (no buyer, no number): removed after this many days. */
const BASKET_RETENTION_DAYS = 30;
/** An order that ran out or was cancelled without ever being paid: the buyer's details are cleared after this many days. */
const UNPAID_ORDER_RETENTION_DAYS = 90;

const BATCH = 1000;
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 3600_000);

/**
 * Removes baskets that ran out before checkout and clears the buyer's details of orders that were never paid.
 * An order with a payment that came in (paid, flagged for a person to settle) keeps its details: someone pays it back.
 */
export async function pruneOldOrders(now = new Date()): Promise<{ removed: number; anonymised: number }> {
  let removed = 0;
  for (;;) {
    const ids = (
      await db()
        .select({ id: order.id })
        .from(order)
        .where(
          and(
            eq(order.status, "expired"),
            isNull(order.number),
            lt(order.expiresAt, daysBefore(now, BASKET_RETENTION_DAYS)),
            notExists(
              db()
                .select({ one: sql`1` })
                .from(payment)
                .where(eq(payment.orderId, order.id)),
            ),
            notExists(
              db()
                .select({ one: sql`1` })
                .from(orderLine)
                .where(eq(orderLine.orderId, order.id)),
            ),
            notExists(
              db()
                .select({ one: sql`1` })
                .from(performanceSeat)
                .where(eq(performanceSeat.orderId, order.id)),
            ),
          ),
        )
        .limit(BATCH)
    ).map((r) => r.id);
    if (ids.length === 0) break;
    await db().delete(order).where(inArray(order.id, ids));
    removed += ids.length;
    if (ids.length < BATCH) break;
  }

  const unpaidBefore = daysBefore(now, UNPAID_ORDER_RETENTION_DAYS);
  const anonymised = await db().transaction(async (tx) => {
    const orders = await tx
      .update(order)
      .set({
        buyerFirstName: null,
        buyerLastName: null,
        buyerEmail: null,
        buyerPhone: null,
        answers: {},
        internalNote: null,
        accessTokenSealed: null,
      })
      .where(
        and(
          or(
            and(eq(order.status, "expired"), lt(order.expiresAt, unpaidBefore)),
            // Cancelled before it was confirmed: no sale either.
            and(eq(order.status, "cancelled"), isNull(order.confirmedAt), lt(order.cancelledAt, unpaidBefore)),
          ),
          isNotNull(order.number),
          or(isNotNull(order.buyerFirstName), isNotNull(order.buyerLastName), isNotNull(order.buyerEmail), isNotNull(order.buyerPhone)),
          notExists(
            db()
              .select({ one: sql`1` })
              .from(payment)
              .where(and(eq(payment.orderId, order.id), eq(payment.status, "paid"))),
          ),
        ),
      )
      .returning({ id: order.id });
    const ids = orders.map((o) => o.id);
    // Who the tickets would have been for goes as well.
    if (ids.length > 0) await tx.update(orderLine).set({ attendeeNames: [] }).where(inArray(orderLine.orderId, ids));
    return orders;
  });
  // Their mails hold the address too: the log of an order without a buyer goes, sooner than EMAIL_LOG_RETENTION_DAYS.
  await db()
    .delete(emailLog)
    .where(
      inArray(
        emailLog.orderId,
        db()
          .select({ id: order.id })
          .from(order)
          .where(
            and(
              inArray(order.status, ["expired", "cancelled"]),
              isNull(order.confirmedAt),
              isNotNull(order.number),
              isNull(order.buyerFirstName),
            ),
          ),
      ),
    );
  return { removed, anonymised: anonymised.length };
}
