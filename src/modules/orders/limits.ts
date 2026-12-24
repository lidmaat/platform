import { and, eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import { type Tx } from "@/db";
import { order, orderLine } from "@/db/schema";
import { passesOn, placesOfLine } from "@/modules/events/places";
import { listTicketLimits } from "@/modules/events/ticket-limits";
import { type TicketType } from "@/modules/events/ticket-types";

// The maximum per date of a ticket type (`maxPerPerformance`, counted in tickets sold: a family ticket is one) and of several
// together (`ticket_limit`, counted in places). Over everyone's baskets and orders: the caller holds the performances' locks.

/** What is asked for: `places` of a ticket type, on these dates (a pass: all of its dates that go on). */
export type WantedPlaces = {
  type: Pick<TicketType, "id" | "persons" | "passScan" | "maxPerPerformance">;
  dates: readonly string[];
  places: number;
};

/** Whether any of these types has a maximum: who counts takes the strong lock. */
export async function hasLimits(tx: Tx, eventId: string, types: readonly WantedPlaces["type"][]): Promise<boolean> {
  if (types.some((t) => t.maxPerPerformance !== null)) return true;
  return (await listTicketLimits(eventId, tx)).some((l) => types.some((t) => l.ticketTypeIds.includes(t.id)));
}

/** Places (without those of cards for visits, which take none on a date) of these ticket types in baskets (still running) and orders, at a performance (null: on all dates), less those that match `except`. */
async function placesOfTypes(tx: Tx, typeIds: readonly string[], performanceId: string | null, now: Date, except: SQL | undefined) {
  const own = performanceId ? (await passesOn(tx, [performanceId])).filter((p) => typeIds.includes(p.ticketTypeId)) : [];
  const passes = own.filter((p) => p.passScan !== "visits").map((p) => p.ticketTypeId);
  const cards = own.filter((p) => p.passScan === "visits").map((p) => p.ticketTypeId);
  const [row] = await tx
    .select({ n: sql<number>`coalesce(sum(${placesOfLine}), 0)::int` })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(
      and(
        inArray(orderLine.ticketTypeId, [...typeIds]),
        performanceId
          ? or(eq(orderLine.performanceId, performanceId), passes.length ? inArray(orderLine.ticketTypeId, passes) : undefined)
          : undefined,
        cards.length ? notInArray(orderLine.ticketTypeId, cards) : undefined,
        eq(orderLine.kind, "ticket"),
        sql`(${order.status} in ('pending_payment', 'confirmed') or (${order.status} = 'cart' and ${order.expiresAt} > ${now}))`,
        except ? sql`not (${except})` : undefined,
      ),
    );
  return row!.n;
}

/** The first maximum that `wanted` would go over, with how many places are left under it; null when it all fits. */
export async function overLimit(
  tx: Tx,
  eventId: string,
  wanted: readonly WantedPlaces[],
  now: Date,
  except?: SQL,
): Promise<{ ticketTypeId: string; left: number } | null> {
  for (const [typeId, own] of Map.groupBy(wanted, (w) => w.type.id)) {
    const { maxPerPerformance, persons, passScan } = own[0]!.type;
    if (maxPerPerformance === null) continue;
    // A pass is one ticket, whatever its dates.
    for (const date of passScan ? [null] : new Set(own.flatMap((w) => w.dates))) {
      const asked = own.filter((w) => date === null || w.dates.includes(date)).reduce((sum, w) => sum + w.places, 0);
      const left = maxPerPerformance * persons - (await placesOfTypes(tx, [typeId], date, now, except));
      if (asked > left) return { ticketTypeId: typeId, left: Math.max(0, left) };
    }
  }
  for (const { ticketTypeIds, maxPerPerformance } of await listTicketLimits(eventId, tx)) {
    const own = wanted.filter((w) => ticketTypeIds.includes(w.type.id) && w.type.passScan !== "visits");
    for (const date of new Set(own.flatMap((w) => w.dates))) {
      const asked = own.filter((w) => w.dates.includes(date)).reduce((sum, w) => sum + w.places, 0);
      const left = maxPerPerformance - (await placesOfTypes(tx, ticketTypeIds, date, now, except));
      if (asked > left) return { ticketTypeId: own[0]!.type.id, left: Math.max(0, left) };
    }
  }
  return null;
}
