import { createApi } from "@/api/app";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { orderRoom } from "@/core/security/realtime-rooms";
import { db, one } from "@/db";
import { extraItem, order, orderLine, ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { findCheckoutPage, findPublicPerformance, listTicketLimits } from "@/modules/events";
import { stopRealtime, subscribe } from "@/modules/realtime/hub";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { listGuests } from "./guests";
import {
  cancelOrder,
  cancelPerformance,
  checkout,
  type CheckoutInput,
  eventSales,
  expireCarts,
  extraBuyers,
  findOrder,
  getCart,
  getOrderDetail as orderDetail,
  holdSeats,
  quoteCheckout,
  scanQr,
  searchScanTickets,
  sellAtBoxOffice,
  setPlaces,
  type BoxOfficeInput,
} from "./index";

// Early prices, family tickets, limits that ticket types share and extras: from the basket to the refund and the door.

const api = createApi();
const year = new Date().getFullYear() + 1;
const buyer = { firstName: "An", lastName: "Peeters", email: "an@example.com", phone: null };
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
let admin: string;
let userId: string;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });

afterAll(stopRealtime);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  userId = one(await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat"))).id;
});

type Type = { id: string };
/** Two days with free places and these ticket types. */
async function festival<N extends string>(types: Record<N, object>, capacity: number | null = 50) {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Festival" } }));
  const dates: { id: string; slug: string }[] = [];
  for (const day of [2, 3])
    dates.push(await json(call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-0${day}T12:00:00+02:00`, capacity })));
  const ids = {} as Record<N, string>;
  for (const [name, body] of Object.entries<object>(types)) {
    const res = await call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: name }, pricing: "fixed", priceCents: 1500, ...body });
    expect(res.status).toBe(201);
    ids[name as N] = (await json<Type>(res)).id;
  }
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { ev, dates, day: dates[0]!.id, ids };
}
const extraOf = async (eventId: string, body: object = {}) =>
  json<{ id: string; sold: number }>(call("POST", `/events/${eventId}/extras`, { name: { nl: "Parkeren" }, priceCents: 500, ...body }));
const extrasIn = async (eventId: string) =>
  (await json<{ extras: { sold: number; handedOut: number; revenueCents: number }[] }>(call("GET", `/events/${eventId}/extras`))).extras;

const place = (performanceId: string, ticketTypeId: string, quantity: number, token: string | null = null, now?: Date) =>
  setPlaces({ token, performanceId, ticketTypeId, quantity }, now);
const buy = (token: string, more: Partial<CheckoutInput> = {}, now?: Date) =>
  checkout({ token, buyer, locale: "nl", choices: [], ...more }, now);
const sell = (performanceId: string, more: Partial<BoxOfficeInput>) =>
  sellAtBoxOffice({ performanceId, seats: [], places: [], buyer, locale: "nl", payment: "cash", ...more }, SYSTEM_ACTOR);
const getOrderDetail = (id: string) => orderDetail(id, { withBuyerPage: false });
const orders = () => db().select().from(order).orderBy(asc(order.createdAt));
const scan = (code: string, performanceId: string) => scanQr({ code, userId, scannedAt: new Date(), performanceId });

describe("an early price", () => {
  it("needs an end, and is lower than the price", async () => {
    const { ev, ids } = await festival({ day: {} });
    const patch = async (body: object) => json<{ code?: string }>(call("PATCH", `/ticket-types/${ids.day}`, body));
    expect(await patch({ earlyPriceCents: 1000 })).toMatchObject({ code: "early_price_invalid" });
    expect(await patch({ earlyPriceCents: 1500, earlyQuantity: 5 })).toMatchObject({ code: "early_price_invalid" });
    const until = `${year}-01-01T00:00:00.000Z`;
    expect(await patch({ earlyPriceCents: 1000, earlyUntil: until })).toMatchObject({ earlyPriceCents: 1000, earlyUntil: until });
    expect((await findPublicPerformance(ev.slug, `${year}-07-02-1200`)) as object).toMatchObject({
      ticketTypes: [{ priceCents: 1000, early: { until: new Date(until), regularCents: 1500 } }],
    });
  });

  it("ends on its moment: the buyer hears the new total before ordering", async () => {
    const until = later(10);
    const { day, ids } = await festival({ day: { earlyPriceCents: 1000, earlyUntil: until.toISOString() } });
    const { token, totalCents } = await place(day, ids.day, 2);
    expect(totalCents).toBe(2000);
    expect(await failure(buy(token!, { expectedTotalCents: 2000 }, until))).toMatchObject({ code: "price_changed" });
    expect((await buy(token!, { expectedTotalCents: 2000 }, new Date(until.getTime() - 1))).totalCents).toBe(2000);
    expect((await sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }] })).totalCents).toBe(1000);
  });

  it("is for the first tickets, and an order that runs out gives them back", async () => {
    const { day, ids } = await festival({ day: { earlyPriceCents: 1000, earlyQuantity: 3 } });
    const first = await place(day, ids.day, 2);
    await buy(first.token!);
    // One is left: the whole order still gets the early price.
    const second = await place(day, ids.day, 2);
    expect((await buy(second.token!)).totalCents).toBe(2000);
    const third = await place(day, ids.day, 1);
    expect(third.totalCents).toBe(1500);
    await expireCarts(later(60));
    const again = await place(day, ids.day, 1, null, later(61));
    expect(again.totalCents).toBe(1000);
  });

  it("goes once when two buyers want the last one", async () => {
    const { day, ids } = await festival({ day: { earlyPriceCents: 1000, earlyQuantity: 1 } });
    const [a, b] = [await place(day, ids.day, 1), await place(day, ids.day, 1)];
    const results = await Promise.allSettled([buy(a.token!, { expectedTotalCents: 1000 }), buy(b.token!, { expectedTotalCents: 1000 })]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "price_changed" } });
  });

  it("is what a discount counts from", async () => {
    const { day, ids } = await festival({ day: { earlyPriceCents: 1000, earlyQuantity: 10 } });
    expect((await call("POST", "/discounts", { name: { nl: "K" }, kind: "percentage", value: 10 })).status).toBe(201);
    expect((await place(day, ids.day, 2)).totalCents).toBe(1800);
  });
});

describe("a family ticket", () => {
  const FAMILY = { family: { priceCents: 3001, persons: 4 }, adult: {} };

  it("takes a place and gives a ticket for each person", async () => {
    const { day, ids } = await festival(FAMILY, 10);
    const cart = await place(day, ids.family, 2);
    expect(cart.places).toMatchObject([{ quantity: 2, persons: 4, unitPriceCents: 3001 }]);
    expect(cart.totalCents).toBe(6002);
    expect(await failure(place(day, ids.adult, 3))).toMatchObject({ code: "places_not_available" });
    // Ten tickets is the most of an order: a third family does not fit.
    expect(await failure(place(day, ids.family, 3, cart.token))).toBeTruthy();
    await buy(cart.token!);
    const [row] = await orders();
    const sold = await getOrderDetail(row!.id);
    expect(sold!.lines).toMatchObject([{ quantity: 2, persons: 4, totalCents: 6002 }]);
    expect((await findOrder(cart.token!))!.lines).toMatchObject([{ quantity: 2, persons: 4, priceCents: 6002 }]);
  });

  it("counts its people for a group discount, and is cancelled as a whole, to the cent", async () => {
    const { ev, day, ids } = await festival(FAMILY);
    expect((await call("POST", "/discounts", { name: { nl: "Groep" }, kind: "percentage", value: 10, minTickets: 5 })).status).toBe(201);
    const quoted = await sell(day, {
      places: [
        { ticketTypeId: ids.family, quantity: 2 },
        { ticketTypeId: ids.adult, quantity: 1 },
      ],
    });
    expect(quoted.totalCents).toBe(7502 - 750);
    const detail = (await getOrderDetail(quoted.id))!;
    expect(detail.tickets).toHaveLength(9);
    expect(detail.tickets.reduce((sum, t) => sum + t.priceCents, 0)).toBe(quoted.totalCents);
    const families = Map.groupBy(
      detail.tickets.filter((t) => t.familyId),
      (t) => t.familyId,
    );
    expect([...families.values()].map((f) => f.length)).toEqual([4, 4]);
    const [first] = families.values();
    expect(await failure(cancelOrder(quoted.id, { ticketIds: [first![0]!.id] }, SYSTEM_ACTOR))).toMatchObject({
      code: "family_ticket_whole",
    });
    const value = first!.reduce((sum, t) => sum + t.priceCents, 0);
    await cancelOrder(quoted.id, { ticketIds: first!.map((t) => t.id), refund: { amountCents: value } }, SYSTEM_ACTOR);
    expect((await getOrderDetail(quoted.id))!.payments[0]).toMatchObject({ refundedCents: value, refundableCents: 0 });
    expect((await eventSales(ev.id)).tickets).toBe(5);
    // Each person goes in with their own code.
    const valid = await db().select().from(ticket).where(eq(ticket.status, "valid"));
    expect((await scan(valid[0]!.code, day)).result).toBe("ok");
    expect((await scan(valid[1]!.code, day)).result).toBe("ok");
    expect((await call("PATCH", `/ticket-types/${ids.family}`, { persons: 3 })).status).toBe(409);
  });

  it("gives back what each ticket of a line cost, when the line does not divide by its tickets", async () => {
    const { day, ids } = await festival(FAMILY);
    const discount = { name: { nl: "Eerste" }, kind: "amount", value: 500, maxTicketsPerOrder: 1 };
    expect((await call("POST", "/discounts", discount)).status).toBe(201);
    const { id } = await sell(day, { places: [{ ticketTypeId: ids.adult, quantity: 3 }] });
    const prices = (await getOrderDetail(id))!.tickets.map((t) => t.priceCents);
    expect(new Set(prices).size).toBe(2);
    const guests = async () => (await listGuests(day))!.guests.map((g) => g.priceCents);
    expect(await guests()).toEqual(prices);
    for (const i of [2, 0, 1]) {
      const { tickets } = (await getOrderDetail(id))!;
      expect(tickets.map((t) => t.priceCents)).toEqual(prices);
      await cancelOrder(id, { ticketIds: [tickets[i]!.id], refund: { amountCents: prices[i]! } }, SYSTEM_ACTOR);
      expect((await getOrderDetail(id))!.refundableCents).toBe(0);
      if (i === 2) expect(await guests()).toEqual(prices.slice(0, 2));
    }
  });

  it("shares its price over numbered seats that make whole families", async () => {
    const { performanceId, typeIds } = await publishedRowEvent(admin, [
      { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 },
      { name: { nl: "Gezin" }, pricing: "fixed", priceCents: 2500, persons: 3 } as never,
    ]);
    const [adult, family] = typeIds as [string, string];
    const keys = await seatKeysOf(performanceId);
    const { token, totalCents } = await holdSeats({ token: null, performanceId, seatKeys: keys.slice(0, 4) });
    expect(totalCents).toBe(4 * 1250);
    const choose = (n: number) => ({
      choices: keys.slice(0, 4).map((seatKey, i) => ({ performanceId, seatKey, ticketTypeId: i < n ? family : adult })),
    });
    expect(await failure(quoteCheckout({ token: token!, ...choose(2) }))).toMatchObject({
      code: "family_ticket_incomplete",
      problems: [{ message: "3" }],
    });
    expect(await failure(buy(token!, choose(4)))).toMatchObject({ code: "family_ticket_incomplete" });
    expect((await quoteCheckout({ token: token!, ...choose(3) })).totalCents).toBe(3750);
    expect((await buy(token!, choose(3))).totalCents).toBe(3750);
    const rows = await db().select().from(orderLine).orderBy(orderLine.id);
    expect(rows.map((r) => r.unitPriceCents).sort((a, b) => a - b)).toEqual([833, 833, 834, 1250]);
    expect(new Set(rows.map((r) => r.familyId)).size).toBe(2);

    const desk = await sell(performanceId, { seats: keys.slice(4, 6).map((seatKey) => ({ seatKey, ticketTypeId: family })) }).catch(
      (e) => e,
    );
    expect(desk).toMatchObject({ code: "family_ticket_incomplete" });
  });

  it("cannot be refused half when a date is cancelled", async () => {
    const { dates, day, ids } = await festival(FAMILY);
    const { token } = await place(day, ids.family, 1);
    await place(dates[1]!.id, ids.adult, 1, token);
    await buy(token!);
    await db().update(order).set({ status: "pending_payment" });
    const sold = await sell(day, { places: [{ ticketTypeId: ids.family, quantity: 1 }] });
    expect(await cancelPerformance(day, { refund: false }, SYSTEM_ACTOR)).toMatchObject({ failed: 0 });
    expect((await getOrderDetail(sold.id))!.status).toBe("cancelled");
  });
});

describe("a limit that ticket types share", () => {
  async function limited(max = 3) {
    const made = await festival({ child: {}, student: {}, adult: {}, family: { persons: 2 } });
    const { ev, ids } = made;
    const res = await call("PUT", `/events/${ev.id}/ticket-limits`, {
      limits: [{ maxPerPerformance: max, ticketTypeIds: [ids.child, ids.student, ids.family] }],
    });
    expect(res.status).toBe(200);
    return made;
  }

  it("counts them together per date, online and at the box office", async () => {
    const { day, dates, ids } = await limited();
    await sell(day, { places: [{ ticketTypeId: ids.child, quantity: 2 }] });
    expect(await failure(sell(day, { places: [{ ticketTypeId: ids.student, quantity: 2 }] }))).toMatchObject({
      code: "ticket_type_limit",
      problems: [{ message: "max:1" }],
    });
    expect(await failure(sell(day, { places: [{ ticketTypeId: ids.family, quantity: 1 }] }))).toMatchObject({ code: "ticket_type_limit" });
    const { token } = await place(day, ids.student, 1);
    expect(await failure(place(day, ids.child, 1))).toBeTruthy();
    await buy(token!);
    await sell(day, { places: [{ ticketTypeId: ids.adult, quantity: 5 }] });
    await sell(dates[1]!.id, { places: [{ ticketTypeId: ids.student, quantity: 3 }] });
  });

  it("holds when two buyers want the last one at once, and comes back when the order runs out", async () => {
    const { day, ids } = await limited(1);
    const results = await Promise.allSettled([place(day, ids.child, 1), place(day, ids.student, 1)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const won = results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ token?: string }>;
    await buy(won.value.token!);
    await expireCarts(later(60));
    expect((await place(day, ids.student, 1, null, later(61))).places).toHaveLength(1);
  });

  it("is for ticket types of the event, and is copied with it", async () => {
    const { ev, ids } = await limited();
    const other = await festival({ x: {} });
    for (const ticketTypeIds of [
      [ids.child, other.ids.x],
      [ids.child, ids.child],
    ])
      expect(
        await json(call("PUT", `/events/${ev.id}/ticket-limits`, { limits: [{ maxPerPerformance: 1, ticketTypeIds }] })),
      ).toMatchObject({ code: "ticket_limit_types_invalid" });
    await extraOf(ev.id);
    const copy = await json<{ id: string; ticketTypes: { id: string; persons: number }[] }>(call("POST", `/events/${ev.id}/duplicate`));
    expect(copy.ticketTypes.map((t) => t.persons)).toEqual([1, 1, 1, 2]);
    const [limit] = await listTicketLimits(copy.id);
    expect(limit!.maxPerPerformance).toBe(3);
    expect(new Set(limit!.ticketTypeIds)).toEqual(new Set([0, 1, 3].map((i) => copy.ticketTypes[i]!.id)));
    expect(await extrasIn(copy.id)).toMatchObject([{ sold: 0 }]);
  });
});

describe("extras", () => {
  it("come next to tickets, without a discount, each with its own code", async () => {
    const { ev, day, ids } = await festival({ day: {} });
    const { id } = await extraOf(ev.id, { stock: 3, maxPerOrder: 2 });
    expect((await call("POST", "/discounts", { name: { nl: "K" }, kind: "percentage", value: 10 })).status).toBe(201);
    expect((await findCheckoutPage(ev.slug)) as object).toMatchObject({ extras: [{ id, priceCents: 500, left: 2 }] });
    const { token } = await place(day, ids.day, 2);
    const extras = [{ extraId: id, quantity: 2 }];
    expect(await quoteCheckout({ token: token!, choices: [], extras })).toMatchObject({
      subtotalCents: 4000,
      totalCents: 3700,
      discounts: [{ amountCents: 300 }],
    });
    expect(await failure(buy(token!, { extras: [{ extraId: id, quantity: 3 }] }))).toMatchObject({
      code: "extra_not_available",
      problems: [{ path: id, message: "2" }],
    });
    expect(await failure(buy(token!, { extras, expectedTotalCents: 2700 }))).toMatchObject({ code: "price_changed" });
    expect((await buy(token!, { extras, expectedTotalCents: 3700 })).totalCents).toBe(3700);
    // Waiting for the payment holds the stock.
    expect(await extrasIn(ev.id)).toMatchObject([{ sold: 2, revenueCents: 0 }]);
    expect(await failure(sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }], extras }))).toMatchObject({
      problems: [{ message: "1" }],
    });
    await expireCarts(later(60));
    expect(await extrasIn(ev.id)).toMatchObject([{ sold: 0 }]);

    const sold = await sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }], extras });
    expect(sold.totalCents).toBe(1350 + 1000);
    expect(await extrasIn(ev.id)).toMatchObject([{ sold: 2, revenueCents: 1000, handedOut: 0 }]);
    expect(await eventSales(ev.id)).toMatchObject({ revenueCents: 2350, extrasCents: 1000, tickets: 1 });
    expect(await extraBuyers(ev.id)).toMatchObject([{ buyerName: "An Peeters", quantity: 2, handedOut: 0 }]);
    expect((await getOrderDetail(sold.id))!.extras).toMatchObject([{ quantity: 2, totalCents: 1000, items: [{}, {}] }]);
    expect((await call("DELETE", `/extras/${id}`)).status).toBe(409);
  });

  it("are sold once when two buyers want the last one", async () => {
    const { ev, day, ids } = await festival({ day: {} });
    const { id } = await extraOf(ev.id, { stock: 1 });
    const extras = [{ extraId: id, quantity: 1 }];
    const baskets = [await place(day, ids.day, 1), await place(day, ids.day, 1)];
    const results = await Promise.allSettled(baskets.map((b) => buy(b.token!, { extras })));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await extrasIn(ev.id)).toMatchObject([{ sold: 1 }]);
    // The one that was refused still has its basket.
    const refused = baskets[results.findIndex((r) => r.status === "rejected")]!;
    expect((await getCart(refused.token!))!.places).toHaveLength(1);
  });

  it("are not sold by themselves, when switched off, or from another event", async () => {
    const { ev, day, ids } = await festival({ day: {} });
    const other = await festival({ day: {} });
    const { id } = await extraOf(ev.id);
    const extras = [{ extraId: id, quantity: 1 }];
    expect(await failure(sell(day, { extras }))).toMatchObject({ code: "no_seats_chosen" });
    expect(await failure(sell(other.day, { places: [{ ticketTypeId: other.ids.day, quantity: 1 }], extras }))).toMatchObject({
      code: "extra_not_available",
    });
    expect((await call("PATCH", `/extras/${id}`, { active: false })).status).toBe(200);
    expect(await failure(sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }], extras }))).toMatchObject({
      code: "extra_not_available",
    });
  });

  it("are handed out once at the door, and found by name", async () => {
    const { ev, day, dates, ids } = await festival({ day: {} });
    const other = await festival({ day: {} });
    const { id } = await extraOf(ev.id);
    await sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }], extras: [{ extraId: id, quantity: 1 }] });
    const { code } = one(await db().select().from(extraItem));
    expect(await scan(code, other.day)).toMatchObject({ result: "extra_other_event" });
    const both = await Promise.all([scan(code, day), scan(code, dates[1]!.id)]);
    expect(both.map((r) => r.result).sort()).toEqual(["extra_duplicate", "extra_ok"]);
    expect(await searchScanTickets(day, "peeters")).toMatchObject([
      { isExtra: false },
      { isExtra: true, code, ticketTypeName: { nl: "Parkeren" }, checkedInAt: expect.any(Date) },
    ]);
    expect(await extrasIn(ev.id)).toMatchObject([{ handedOut: 1 }]);
  });

  it("tell the buyer's open order page when they are handed out, once", async () => {
    const { ev, day, ids } = await festival({ day: {} });
    const { id } = await extraOf(ev.id);
    const sold = await sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }], extras: [{ extraId: id, quantity: 2 }] });
    const [first, second] = await db().select().from(extraItem);
    const page = { message: vi.fn(), resync: vi.fn() };
    const stop = await subscribe(orderRoom(sold.id), page);
    try {
      const results = [await scan(first!.code, day), await scan(first!.code, day), await scan(second!.code, day)];
      expect(results.map((r) => r.result)).toEqual(["extra_ok", "extra_duplicate", "extra_ok"]);
      await vi.waitFor(() => expect(page.message.mock.calls.length).toBeGreaterThanOrEqual(2));
      expect(page.message.mock.calls).toEqual([['{"status":"confirmed"}'], ['{"status":"confirmed"}']]);
    } finally {
      stop();
    }
  });

  it("can be paid back one by one, and give the stock back", async () => {
    const { ev, day, ids } = await festival({ day: {} });
    const { id } = await extraOf(ev.id, { stock: 2 });
    const sold = await sell(day, { places: [{ ticketTypeId: ids.day, quantity: 1 }], extras: [{ extraId: id, quantity: 2 }] });
    const items = (await getOrderDetail(sold.id))!.extras[0]!.items;
    const one$ = { extraItemIds: [items[0]!.id] };
    expect(await failure(cancelOrder(sold.id, { ...one$, refund: { amountCents: 501 } }, SYSTEM_ACTOR))).toMatchObject({
      code: "refund_too_high",
    });
    await cancelOrder(sold.id, { ...one$, refund: { amountCents: 500 } }, SYSTEM_ACTOR);
    expect(await failure(cancelOrder(sold.id, one$, SYSTEM_ACTOR))).toMatchObject({ code: "ticket_not_cancellable" });
    expect(await getOrderDetail(sold.id)).toMatchObject({ status: "confirmed", tickets: [{ status: "valid" }] });
    expect(await extrasIn(ev.id)).toMatchObject([{ sold: 1, revenueCents: 500 }]);
    const { code } = one(await db().select().from(extraItem).where(eq(extraItem.id, items[0]!.id)));
    expect(await scan(code, day)).toMatchObject({ result: "extra_cancelled" });
    await cancelOrder(sold.id, {}, SYSTEM_ACTOR);
    expect((await getOrderDetail(sold.id))!.extras[0]!.items.map((i) => i.status)).toEqual(["cancelled", "cancelled"]);
    expect(await extrasIn(ev.id)).toMatchObject([{ sold: 0 }]);
  });
});
