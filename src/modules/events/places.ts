import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { type Availability, availabilityOf, type PlaceCounts } from "@/core/availability";
import { isOver, type PassDate, type PerformanceStatus, saleEndOf, type SaleTimes, type SeatStatus, soldUntil } from "@/core/events";
import { type Reader } from "@/db";
import { getRegional } from "@/modules/organization/basics";
import { order, orderLine, performance, performanceSeat, subscriptionPerformance, ticketType, ticketTypePerformance } from "@/db/schema";

// How many places a performance has left: seats by status and free places (no seat) by order line.
// Used by the public pages, the live updates after a change, and by orders when they take places.
// Reads only the tables, so the rest of the events module and orders can both depend on it.

/**
 * What a buyer should think a seat's status is at `now`: a seat of a basket whose time is over
 * is free (the job that gives it back may not have run yet; `holdSeats` can take it anyway).
 */
export const liveStatus = (now: Date): SQL<SeatStatus> =>
  sql<SeatStatus>`case when ${performanceSeat.status} = 'held' and ${performanceSeat.holdExpiresAt} <= ${now} then 'available' else ${performanceSeat.status} end`;

/** How many places an order line takes: its quantity, less its tickets that were cancelled (they give their place back). */
export const placesOfLine = sql<number>`(${orderLine.quantity} - (select count(*)::int from ticket t where t.order_line_id = ${orderLine.id} and t.status = 'cancelled'))`;

// A pass (a ticket type with `passScan`) has one order line and one ticket, on the date it was bought for, but is valid on
// all its dates. Those do not change anymore once it is ordered, so what it takes there is worked out from them.

/** The passes that are valid on these dates, a row per date. */
export const passesOn = (q: Reader, performanceIds: readonly string[]) =>
  q
    .select({
      performanceId: ticketTypePerformance.performanceId,
      ticketTypeId: ticketTypePerformance.ticketTypeId,
      passScan: ticketType.passScan,
    })
    .from(ticketTypePerformance)
    .innerJoin(ticketType, and(eq(ticketType.id, ticketTypePerformance.ticketTypeId), isNotNull(ticketType.passScan)))
    .where(inArray(ticketTypePerformance.performanceId, [...performanceIds]));

/** Which of these performances a pass or a flex pass names as one of its dates: those have no numbered seats. */
export async function datesInPass(q: Reader, performanceIds: readonly string[]): Promise<Set<string>> {
  const rows = await q
    .selectDistinct({ id: ticketTypePerformance.performanceId })
    .from(ticketTypePerformance)
    .innerJoin(ticketType, eq(ticketType.id, ticketTypePerformance.ticketTypeId))
    .where(
      and(
        inArray(ticketTypePerformance.performanceId, [...performanceIds]),
        or(isNotNull(ticketType.passScan), isNotNull(ticketType.flexDates)),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

type PassDateRow = PassDate & { ticketTypeId: string; performanceId: string; endsAt: Date | null; status: PerformanceStatus };

/** The dates of those of these ticket types that are passes, soonest first. The others are not in the map. */
export async function passDatesOfTypes(q: Reader, ticketTypeIds: readonly (string | null)[]): Promise<Map<string, PassDateRow[]>> {
  const ids = [...new Set(ticketTypeIds.filter((id) => id !== null))];
  if (ids.length === 0) return new Map();
  const rows = await q
    .select({
      ticketTypeId: ticketTypePerformance.ticketTypeId,
      performanceId: performance.id,
      startsAt: performance.startsAt,
      endsAt: performance.endsAt,
      status: performance.status,
      entryFrom: ticketTypePerformance.entryFrom,
      entryUntil: ticketTypePerformance.entryUntil,
    })
    .from(ticketTypePerformance)
    .innerJoin(ticketType, and(eq(ticketType.id, ticketTypePerformance.ticketTypeId), isNotNull(ticketType.passScan)))
    .innerJoin(performance, eq(performance.id, ticketTypePerformance.performanceId))
    .where(inArray(ticketTypePerformance.ticketTypeId, ids))
    .orderBy(asc(performance.startsAt), asc(performance.id));
  return Map.groupBy(rows, (r) => r.ticketTypeId);
}

/** What a buyer or staff sees of them: the dates that go on (all of them when none does). Null when it is no pass. */
export function shownPassDates(rows: PassDateRow[] | undefined): PassDate[] | null {
  if (!rows) return null;
  const on = rows.filter((r) => r.status === "scheduled");
  return (on.length ? on : rows).map(({ startsAt, entryFrom, entryUntil }) => ({ startsAt, entryFrom, entryUntil }));
}

/** Until when these performances are sold online: until they start (a time slot: ends), or longer for a public ticket type with an end of the entry. */
export async function salesEnds(q: Reader, performances: readonly ({ id: string } & SaleTimes)[], now: Date): Promise<Map<string, Date>> {
  const ends = new Map(performances.map((p) => [p.id, saleEndOf(p)]));
  // Only for the dates that go on now does it matter.
  const running = performances.filter((p) => p.startsAt <= now && !isOver(p, now));
  if (running.length === 0) return ends;
  const { performanceId, entryFrom, entryUntil } = ticketTypePerformance;
  const [entries, { timezone }] = await Promise.all([
    q
      .select({ performanceId, entryFrom, entryUntil })
      .from(ticketTypePerformance)
      .innerJoin(ticketType, eq(ticketType.id, ticketTypePerformance.ticketTypeId))
      .where(
        and(
          inArray(
            performanceId,
            running.map((p) => p.id),
          ),
          isNotNull(entryUntil),
          eq(ticketType.visibility, "public"),
          isNull(ticketType.passScan),
        ),
      ),
    getRegional(q),
  ]);
  for (const entry of entries) {
    const p = running.find((x) => x.id === entry.performanceId)!;
    const end = soldUntil({ dates: [entry] }, p, timezone);
    if (end > ends.get(p.id)!) ends.set(p.id, end);
  }
  return ends;
}

/** How many tickets of each of these types are in orders (one that is cancelled does not count), over all dates. */
export async function ticketsSold(q: Reader, ticketTypeIds: readonly string[]): Promise<Map<string, number>> {
  if (ticketTypeIds.length === 0) return new Map();
  const rows = await q
    .select({ id: orderLine.ticketTypeId, n: sql<number>`coalesce(sum(${placesOfLine}), 0)::int` })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(inArray(orderLine.ticketTypeId, [...ticketTypeIds]), inArray(order.status, ["pending_payment", "confirmed"])))
    .groupBy(orderLine.ticketTypeId);
  return new Map(rows.map((r) => [r.id!, r.n]));
}

/** Every date these lines (or tickets) take a place on, in the order their rows are locked. */
export async function datesOfLines(
  q: Reader,
  lines: readonly { performanceId: string | null; ticketTypeId: string | null }[],
): Promise<string[]> {
  const passes = await passDatesOfTypes(
    q,
    lines.map((l) => l.ticketTypeId),
  );
  const ids = lines.flatMap((l) => [l.performanceId!, ...(passes.get(l.ticketTypeId ?? "") ?? []).map((d) => d.performanceId)]);
  return [...new Set(ids)].sort();
}

/**
 * Free places (no seat) taken per performance: `sold` in orders that are being paid or done, `held` in
 * baskets whose time is not over; a pass counts on each of its dates (a card for visits on none). `exceptLine` leaves out one order line (the one
 * being changed).
 */
export async function placesTaken(
  q: Reader,
  performanceIds: readonly string[],
  now: Date,
  exceptLine?: string,
): Promise<Map<string, { held: number; sold: number }>> {
  const result = new Map<string, { held: number; sold: number }>();
  if (performanceIds.length === 0) return result;
  const passes = await passesOn(q, performanceIds);
  const passIds = [...new Set(passes.map((p) => p.ticketTypeId))];
  const count = (id: typeof orderLine.performanceId | typeof orderLine.ticketTypeId, where: SQL | undefined) =>
    q
      .select({ id, status: order.status, n: sql<number>`coalesce(sum(${placesOfLine}), 0)::int` })
      .from(orderLine)
      .innerJoin(order, eq(order.id, orderLine.orderId))
      .where(
        and(
          where,
          sql`${orderLine.seatId} is null`,
          eq(orderLine.kind, "ticket"),
          sql`(${order.status} in ('pending_payment', 'confirmed') or (${order.status} = 'cart' and ${order.expiresAt} > ${now}))`,
          exceptLine ? ne(orderLine.id, exceptLine) : undefined,
        ),
      )
      .groupBy(id, order.status);
  const rows = await count(
    orderLine.performanceId,
    and(inArray(orderLine.performanceId, [...performanceIds]), passIds.length ? notInArray(orderLine.ticketTypeId, passIds) : undefined),
  );
  const ofPasses = passIds.length ? await count(orderLine.ticketTypeId, inArray(orderLine.ticketTypeId, passIds)) : [];
  for (const { id, status, n } of [
    ...rows,
    ...ofPasses.flatMap((r) =>
      passes.filter((p) => p.ticketTypeId === r.id && p.passScan !== "visits").map((p) => ({ ...r, id: p.performanceId })),
    ),
  ]) {
    const taken = result.get(id!) ?? { held: 0, sold: 0 };
    if (status === "cart") taken.held += n;
    else taken.sold += n;
    result.set(id!, taken);
  }
  return result;
}

/**
 * The zones a buyer cannot have on these performances, as every ticket type sold there says they are not for sale (the box
 * office may still sell them). Only for performances that have such zones.
 */
export async function zonesNotForSale(q: Reader, performanceIds: readonly string[]): Promise<Map<string, string[]>> {
  if (performanceIds.length === 0) return new Map();
  const rows = await q
    .select({ id: performance.id, zonePrices: ticketType.zonePrices })
    .from(performance)
    .innerJoin(ticketType, eq(ticketType.eventId, performance.eventId))
    .where(
      and(
        inArray(performance.id, [...performanceIds]),
        eq(ticketType.visibility, "public"),
        isNull(ticketType.passScan),
        isNull(ticketType.flexDates),
        or(
          ticketType.allDates,
          sql`exists (select 1 from ticket_type_performance d where d.ticket_type_id = ${ticketType.id} and d.performance_id = ${performance.id})`,
        ),
      ),
    );
  const result = new Map<string, string[]>();
  for (const [id, types] of Map.groupBy(rows, (r) => r.id)) {
    const zones = Object.keys(types[0]!.zonePrices).filter((zone) => types.every((t) => t.zonePrices[zone] === null));
    if (zones.length) result.set(id, zones);
  }
  return result;
}

/**
 * Places per performance: seats by status (blocked ones and zones without a price are not for sale), or free places without seats (Infinity without a capacity). A capacity
 * next to seats is not counted: free places are not sold there (online nor at the box office), so they would keep a
 * sold-out date "available".
 */
export async function placesOf(
  q: Reader,
  performances: { id: string; capacity: number | null; seatingPlanId: string | null }[],
  now: Date,
): Promise<Map<string, PlaceCounts>> {
  const result = new Map<string, PlaceCounts>(performances.map((p) => [p.id, { total: 0, free: 0, held: 0 }]));
  if (performances.length === 0) return result;
  const seatedIds = performances.filter((p) => p.seatingPlanId).map((p) => p.id);
  const offSale = [...(await zonesNotForSale(q, seatedIds))].flatMap(([id, zones]) => zones.map((z) => sql`(${id}::uuid, ${z})`));
  const rows = await q
    .select({ id: performanceSeat.performanceId, status: liveStatus(now), n: sql<number>`count(*)::int` })
    .from(performanceSeat)
    .where(
      and(
        inArray(
          performanceSeat.performanceId,
          performances.map((p) => p.id),
        ),
        offSale.length
          ? sql`not exists (select 1 from seat s where s.id = ${performanceSeat.seatId} and (${performanceSeat.performanceId}, s.zone_key) in (${sql.join(offSale, sql`, `)}))`
          : undefined,
      ),
    )
    // By position: the status is an expression with a parameter, which Postgres would not see as the same twice.
    .groupBy(sql`1`, sql`2`);
  const seated = new Set<string>();
  for (const { id, status, n } of rows) {
    seated.add(id);
    const place = result.get(id)!;
    if (status === "blocked") continue;
    place.total += n;
    if (status === "available") place.free += n;
    if (status === "held") place.held += n;
  }
  for (const p of performances)
    if (p.capacity === null && !p.seatingPlanId) Object.assign(result.get(p.id)!, { total: Infinity, free: Infinity });
  // They are counted only where a capacity is set and there are no seats: a date with a seating plan skips this
  // query, which runs in every seat hold of a big sale (it would read every order line of the date to find none).
  const withPlaces = performances.filter((p) => (p.capacity ?? 0) > 0 && !seated.has(p.id));
  for (const p of withPlaces) Object.assign(result.get(p.id)!, { total: p.capacity!, free: p.capacity! });
  for (const [id, taken] of await placesTaken(
    q,
    withPlaces.map((p) => p.id),
    now,
  )) {
    const place = result.get(id)!;
    place.free -= taken.held + taken.sold;
    place.held += taken.held;
  }
  return result;
}

/**
 * How a performance stands for buyers, and how many free places (no seat) are left: after a change,
 * read it in the transaction that made it. `freePlaces` is null at a performance with a seating
 * plan, and when the places are unlimited.
 */
export async function standingOfPerformance(
  q: Reader,
  performanceId: string,
  now = new Date(),
): Promise<{ availability: Availability; freePlaces: number | null }> {
  const [row] = await q
    .select({ id: performance.id, capacity: performance.capacity, seatingPlanId: performance.seatingPlanId })
    .from(performance)
    .where(eq(performance.id, performanceId));
  if (!row) return { availability: "sold_out", freePlaces: null };
  const place = (await placesOf(q, [row], now)).get(row.id)!;
  return {
    availability: availabilityOf(place),
    freePlaces: row.seatingPlanId === null && row.capacity !== null ? Math.max(0, place.free) : null,
  };
}

// Whether anything was ordered of an event, a date or a ticket type: what staff may still change depends
// on it. Reads only the tables, so the events module does not depend on orders.

/**
 * Whether any order line matches: of an order (also a cancelled one, which is kept) or of a basket. Orders
 * and baskets that ran out lose their lines. The caller holds the event's lock.
 */
export async function hasOrderLines(q: Reader, where: SQL): Promise<boolean> {
  const rows = await q.select({ id: orderLine.id }).from(orderLine).where(where).limit(1);
  return rows.length > 0;
}

/** A date in a subscription keeps its seats and stays: a seat there is one of a series. */
export async function refuseInSubscription(q: Reader, performanceIds: readonly string[]): Promise<void> {
  const rows = await q
    .select({ id: subscriptionPerformance.subscriptionId })
    .from(subscriptionPerformance)
    .where(inArray(subscriptionPerformance.performanceId, [...performanceIds]))
    .limit(1);
  if (rows.length > 0) throw new DomainError("performance_in_subscription");
}

/** The same, for the lines of these performances and of the passes that are valid on them. */
export async function performancesHaveOrders(q: Reader, performanceIds: readonly string[]): Promise<boolean> {
  if (performanceIds.length === 0) return false;
  const passes = (await passesOn(q, performanceIds)).map((p) => p.ticketTypeId);
  return hasOrderLines(q, or(inArray(orderLine.performanceId, [...performanceIds]), inArray(orderLine.ticketTypeId, passes))!);
}
