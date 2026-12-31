import { and, eq, inArray } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { resolveText } from "@/core/text";
import { db, lockRow, type Reader, type Tx } from "@/db";
import { emailLog, event, order, orderLine, performance, ticket, venue } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { updatePerformance } from "@/modules/events/performances";
import { queueEmail } from "@/modules/mail/send";
import { parseEmailData } from "@/modules/mail/templates";
import { getRegional } from "@/modules/organization/basics";
import { buyerToken, ticketsFor } from "./shared";

// A performance that gets another date, time or venue after tickets were sold: its buyers can be told by mail, with what it
// was and what it becomes. Only when staff asks for it: a small correction needs no mail.

type PerformancePatch = Parameters<typeof updatePerformance>[1];

/** The confirmed orders with a valid ticket (or pass) for the performance. */
const ordersFor = async (q: Reader, performanceId: string) =>
  q
    .selectDistinct({
      id: order.id,
      number: order.number,
      firstName: order.buyerFirstName,
      email: order.buyerEmail,
      locale: order.locale,
      token: order.accessTokenSealed,
    })
    .from(order)
    .innerJoin(orderLine, eq(orderLine.orderId, order.id))
    .innerJoin(ticket, eq(ticket.orderLineId, orderLine.id))
    .where(and(eq(order.status, "confirmed"), eq(ticket.status, "valid"), await ticketsFor(q, [performanceId])));

/** How many orders a mail about the performance reaches, and how many it does not: sold at the box office without an address. */
export async function countBuyers(performanceId: string): Promise<{ orders: number; withoutEmail: number }> {
  const [found] = await db().select({ id: performance.id }).from(performance).where(eq(performance.id, performanceId));
  if (!found) throw new DomainError("performance_not_found");
  const orders = await ordersFor(db(), performanceId);
  const withEmail = orders.filter((o) => o.email).length;
  return { orders: withEmail, withoutEmail: orders.length - withEmail };
}

type Moment = Pick<typeof performance.$inferSelect, "startsAt" | "venueId">;

async function mailBuyers(tx: Tx, row: typeof performance.$inferSelect, was: Moment): Promise<void> {
  if (row.status !== "scheduled") return;
  if (row.startsAt.getTime() === was.startsAt.getTime() && row.venueId === was.venueId) return;
  const { timezone: timeZone, defaultLocale } = await getRegional(tx);
  const [parent] = await tx.select({ title: event.title }).from(event).where(eq(event.id, row.eventId));
  const venueIds = [was.venueId, row.venueId].filter((id) => id !== null);
  const venues = await tx.select({ id: venue.id, name: venue.name }).from(venue).where(inArray(venue.id, venueIds));
  for (const o of await ordersFor(tx, row.id)) {
    if (!o.email || !o.firstName || !o.number) continue;
    const format = new Intl.DateTimeFormat(o.locale, { dateStyle: "full", timeStyle: "short", timeZone });
    const details = (m: Moment) => ({ when: format.format(m.startsAt), venue: venues.find((v) => v.id === m.venueId)?.name });
    await queueEmail(
      {
        to: o.email,
        template: "performanceMoved",
        orderId: o.id,
        locale: o.locale,
        data: {
          firstName: o.firstName,
          number: o.number,
          eventTitle: resolveText(parent!.title, o.locale, defaultLocale),
          performanceId: row.id,
          was: details(was),
          now: details(row),
          token: buyerToken(o.token) ?? undefined,
        },
      },
      tx,
    );
  }
}

/** Changes a performance like `updatePerformance`, and mails its buyers when it gets another date, time or venue. */
export const movePerformance = (id: string, patch: PerformancePatch, actor: Actor) => updatePerformance(id, patch, actor, mailBuyers);

/** Sends a mail about a moved performance again: the same mail, to the buyer's address of now. */
export async function resendMoved(logId: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const [log] = await tx.select().from(emailLog).where(eq(emailLog.id, logId));
    if (!log?.orderId || !log.previewData) throw new DomainError("mail_unavailable");
    const row = await lockRow(tx, order, log.orderId, "order_not_found");
    if (row.status !== "confirmed" || !row.buyerEmail) throw new DomainError("order_not_confirmed");
    // The log keeps the mail without its secret.
    const data = { ...log.previewData, token: buyerToken(row.accessTokenSealed) ?? undefined };
    await queueEmail(
      {
        to: row.buyerEmail,
        template: "performanceMoved",
        orderId: row.id,
        locale: log.locale,
        resentFromId: log.resentFromId ?? log.id,
        sentByUserId: actor.userId,
        data: parseEmailData("performanceMoved", data),
      },
      tx,
    );
    await recordChange(tx, actor, {
      action: "order.mail_resend",
      entity: { type: "order", id: row.id, label: row.number },
      extra: { recipient: { from: null, to: row.buyerEmail } },
    });
  });
}
