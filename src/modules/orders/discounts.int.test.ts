import { createApi } from "@/api/app";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, one } from "@/db";
import { auditLog, order, orderLine } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { apiCall, cookieOf, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, rowPlan, seatKeysOf } from "@test/shop";
import {
  cancelOrder,
  cancelPerformance,
  checkout,
  type CheckoutInput,
  eventSales,
  expireCarts,
  findOrder,
  getCart,
  getOrderDetail,
  holdSeats,
  holdSubscription,
  quoteCheckout,
  sellAtBoxOffice,
  sellSubscription,
  setPlaces,
} from "./index";

// Discounts from the basket to the refund: which ones an order gets, what is on its lines, and how often one can be used.

const api = createApi();
const year = new Date().getFullYear() + 1;
const buyer = { firstName: "An", lastName: "Peeters", email: "an@example.com", phone: null };
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
let admin: string;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });

type Made = { id: string; code: string | null; uses: number };
async function discount(body: object) {
  const res = await call("POST", "/discounts", { name: { nl: "Korting" }, kind: "percentage", value: 10, ...body });
  expect(res.status).toBe(201);
  return json<Made>(res);
}
const usesOf = async (id: string) => (await json<Made>(call("GET", `/discounts/${id}`))).uses;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

/** Three days with free places, € 12,55 a ticket. */
async function festival() {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Festival" } }));
  const dates: { id: string; slug: string }[] = [];
  for (const day of [2, 3, 4])
    dates.push(await json(call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-0${day}T12:00:00+02:00`, capacity: 50 })));
  const type = await json<{ id: string }>(
    call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "Dag" }, pricing: "fixed", priceCents: 1255 }),
  );
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { ev, dates, typeId: type.id };
}

const place = (performanceId: string, ticketTypeId: string, quantity: number, token: string | null = null) =>
  setPlaces({ token, performanceId, ticketTypeId, quantity });
const buy = (token: string, more: Partial<CheckoutInput> = {}, now?: Date) =>
  checkout({ token, buyer, locale: "nl", choices: [], ...more }, now);
const lines = (orderId: string) => db().select().from(orderLine).where(eq(orderLine.orderId, orderId)).orderBy(orderLine.id);
const latest = async () => one(await db().select().from(order).orderBy(order.createdAt)).id;

describe("a discount that counts by itself", () => {
  it("shows in the basket, goes when a ticket goes, and is on the order to the cent", async () => {
    const { dates, typeId } = await festival();
    await discount({ name: { nl: "Groep" }, minTickets: 10 });
    const nine = await place(dates[0]!.id, typeId, 9);
    expect([nine.discounts, nine.totalCents]).toEqual([[], 9 * 1255]);
    const ten = await place(dates[0]!.id, typeId, 10, nine.token);
    expect(ten.discounts).toMatchObject([{ name: { nl: "Groep" }, amountCents: 1260 }]);
    expect(ten.totalCents).toBe(12550 - 1260);
    expect((await place(dates[0]!.id, typeId, 9, nine.token)).discounts).toEqual([]);
    await place(dates[0]!.id, typeId, 10, nine.token);

    // The buyer saw the full price: they hear the other total first.
    expect(await failure(buy(nine.token!, { expectedTotalCents: 12550 }))).toMatchObject({
      code: "price_changed",
      problems: [{ path: "totalCents", message: "11290" }],
    });
    expect((await buy(nine.token!, { expectedTotalCents: 11290 })).totalCents).toBe(11290);
    const id = await latest();
    const [row] = await db().select().from(order).where(eq(order.id, id));
    expect(row).toMatchObject({ subtotalCents: 12550, discountCents: 1260, totalCents: 11290 });
    expect(await lines(id)).toMatchObject([{ unitPriceCents: 1255, discountCents: 1260, totalCents: 11290 }]);
    expect(await findOrder(nine.token!)).toMatchObject({
      totalCents: 11290,
      discounts: [{ name: { nl: "Groep" }, code: null, amountCents: 1260 }],
      lines: [{ priceCents: 12550 }],
    });
  });

  it("can need several dates", async () => {
    const { dates, typeId } = await festival();
    await discount({ kind: "amount", value: 300, minDates: 3 });
    const { token } = await place(dates[0]!.id, typeId, 2);
    expect((await place(dates[1]!.id, typeId, 1, token)).discounts).toEqual([]);
    expect((await place(dates[2]!.id, typeId, 1, token)).totalCents).toBe(4 * 955);
  });

  it("can end while the basket waits, and an order keeps what it got", async () => {
    const { dates, typeId } = await festival();
    const made = await discount({ value: 50 });
    const { token } = await place(dates[0]!.id, typeId, 1);
    await buy(token!, { expectedTotalCents: 627 });
    const second = await place(dates[0]!.id, typeId, 1);
    expect((await call("PUT", `/discounts/${made.id}`, { name: { nl: "X" }, kind: "percentage", value: 50, active: false })).status).toBe(
      200,
    );
    expect((await getCart(second.token!))!.totalCents).toBe(1255);
    await expect(buy(second.token!, { expectedTotalCents: 627 })).rejects.toMatchObject({ code: "price_changed" });
    expect((await call("DELETE", `/discounts/${made.id}`)).status).toBe(204);
    expect(await findOrder(token!)).toMatchObject({ totalCents: 627, discounts: [{ name: { nl: "Korting" }, amountCents: 628 }] });
  });

  it("of everything makes an order free, and confirms it at once", async () => {
    const { dates, typeId } = await festival();
    await discount({ value: 100 });
    const { token } = await place(dates[0]!.id, typeId, 2);
    expect(await buy(token!)).toMatchObject({ status: "confirmed", totalCents: 0 });
    expect((await findOrder(token!))!.tickets).toHaveLength(2);
  });
});

describe("a code", () => {
  it("counts for who types it, whatever the case, and says why it does not", async () => {
    const { dates, typeId } = await festival();
    await discount({ code: "leden", value: 20 });
    await discount({ code: "GROOT", minTickets: 5 });
    await discount({ code: "SOLO", value: 5 });
    await discount({ value: 10 });
    const { token, totalCents } = await place(dates[0]!.id, typeId, 1);
    expect(totalCents).toBe(1255 - 126);
    const quote = (discountCode: string) => quoteCheckout({ token: token!, choices: [], discountCode });
    expect(await quote(" Leden ")).toMatchObject({ code: "applied", totalCents: 1004, discounts: [{ code: "LEDEN", amountCents: 251 }] });
    expect(await quote("GROOT")).toMatchObject({ code: "min_tickets:5", totalCents: 1129 });
    expect(await quote("SOLO")).toMatchObject({ code: "not_better", totalCents: 1129 });
    expect(await quote("NIETS")).toMatchObject({ code: "not_found", totalCents: 1129 });

    expect(await failure(buy(token!, { discountCode: "GROOT" }))).toMatchObject({
      code: "discount_code_rejected",
      problems: [{ message: "min_tickets:5" }],
    });
    expect((await buy(token!, { discountCode: "leden", expectedTotalCents: 1004 })).totalCents).toBe(1004);
  });

  it("with one use left goes to one of two buyers, and comes back when that order runs out or is cancelled", async () => {
    const { dates, typeId } = await festival();
    const made = await discount({ code: "EENMALIG", maxUses: 1 });
    const baskets = [await place(dates[0]!.id, typeId, 2), await place(dates[1]!.id, typeId, 1)];
    // A basket does not use it up yet.
    expect(await usesOf(made.id)).toBe(0);
    const results = await Promise.allSettled(baskets.map((b) => buy(b.token!, { discountCode: "EENMALIG" })));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "discount_code_rejected", problems: [{ message: "used_up" }] },
    });
    expect(await usesOf(made.id)).toBe(1);

    await expireCarts(later(60));
    expect(await usesOf(made.id)).toBe(0);
    const sold = await sellAtBoxOffice(
      {
        performanceId: dates[0]!.id,
        seats: [],
        places: [{ ticketTypeId: typeId, quantity: 1 }],
        buyer,
        locale: "nl",
        payment: "cash",
        discountCode: "EENMALIG",
        expectedTotalCents: 1129,
      },
      SYSTEM_ACTOR,
    );
    expect(await usesOf(made.id)).toBe(1);
    await cancelOrder(sold.id, {}, SYSTEM_ACTOR);
    expect(await usesOf(made.id)).toBe(0);
  });

  it("cannot be found by trying", async () => {
    const { ev, dates, typeId } = await festival();
    await discount({ code: "GEHEIM" });
    const held = await apiCall(api, "POST", "/cart/places", {
      body: { eventSlug: ev.slug, performanceSlug: dates[0]!.slug, ticketTypeId: typeId, quantity: 1 },
    });
    const cookie = cookieOf(held)!;
    const ask = (discountCode: string | null) => apiCall(api, "POST", "/checkout/price", { cookie, body: { discountCode } });
    expect(await json(ask("geheim"))).toMatchObject({ code: "applied", subtotalCents: 1255, totalCents: 1129 });
    for (let i = 0; i < 20; i++) expect((await ask(`GOK-${i}`)).status).toBe(200);
    expect((await ask("GEHEIM")).status).toBe(429);
    expect((await ask(null)).status).toBe(200);
  });
});

describe("what a discount is for", () => {
  it("follows the ticket type chosen per seat, and stays with nothing once that is deleted", async () => {
    const { performanceId, typeIds } = await publishedRowEvent(admin, [
      { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 2000 },
      { name: { nl: "Kind" }, pricing: "fixed", priceCents: 1000 },
    ]);
    const made = await discount({ value: 50, allTickets: false, targets: { ticketTypeIds: [typeIds[1]] } });
    const [a, b] = (await seatKeysOf(performanceId)) as [string, string];
    const { token, totalCents } = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });
    expect(totalCents).toBe(4000);
    const choices = [{ performanceId, seatKey: b, ticketTypeId: typeIds[1]! }];
    expect(await quoteCheckout({ token: token!, choices })).toMatchObject({ subtotalCents: 3000, totalCents: 2500 });
    expect((await buy(token!, { choices, expectedTotalCents: 2500 })).totalCents).toBe(2500);
    expect((await lines(await latest())).map((l) => l.totalCents)).toEqual([2000, 500]);

    const draft = await json<{ id: string }>(call("POST", "/events", { title: { nl: "Concept" } }));
    const type = await json<{ id: string }>(call("POST", `/events/${draft.id}/ticket-types`, { name: { nl: "Weg" }, pricing: "free" }));
    await discount({ allTickets: false, targets: { ticketTypeIds: [type.id] } });
    expect((await call("DELETE", `/ticket-types/${type.id}`)).status).toBe(204);
    const { dates, typeId } = await festival();
    expect((await place(dates[0]!.id, typeId, 1)).totalCents).toBe(1255);
    expect(await usesOf(made.id)).toBe(1);
  });
});

describe("money after the sale", () => {
  it("follows the discounted price: a cancelled ticket, a cancelled date and the sales", async () => {
    const { ev, dates, typeId } = await festival();
    await discount({ value: 20 });
    const sell = (performanceId: string, quantity: number) =>
      sellAtBoxOffice(
        { performanceId, seats: [], places: [{ ticketTypeId: typeId, quantity }], buyer, locale: "nl", payment: "cash" },
        SYSTEM_ACTOR,
      );
    const sold = await sell(dates[0]!.id, 2);
    expect(sold.totalCents).toBe(2 * 1004);
    const detail = (await getOrderDetail(sold.id, { withBuyerPage: false }))!;
    expect(detail).toMatchObject({ discounts: [{ amountCents: 502 }], lines: [{ discountCents: 502, totalCents: 2008 }] });
    expect(detail.tickets.map((t) => t.priceCents)).toEqual([1004, 1004]);
    await cancelOrder(sold.id, { ticketIds: [detail.tickets[0]!.id], refund: { amountCents: 1004 } }, SYSTEM_ACTOR);
    expect((await getOrderDetail(sold.id, { withBuyerPage: false }))!.payments[0]).toMatchObject({
      refundedCents: 1004,
      refundableCents: 0,
    });

    expect((await eventSales(ev.id)).revenueCents).toBe(1004);
    const other = await sell(dates[1]!.id, 1);
    await cancelPerformance(dates[1]!.id, { refund: false }, SYSTEM_ACTOR);
    expect((await getOrderDetail(other.id, { withBuyerPage: false }))!.payments[0]).toMatchObject({
      amountCents: 1004,
      refundableCents: 1004,
    });
  });
});

describe("a subscription", () => {
  it("is one ticket for all its dates: the discount is split over them", async () => {
    const venueId = (await json<{ id: string }>(call("POST", "/venues", { name: "Zaal" }))).id;
    const planId = await rowPlan(admin, venueId);
    const ids: string[] = [];
    for (const month of [3, 4, 5]) {
      const ev = await json<{ id: string }>(call("POST", "/events", { title: { nl: `Stuk ${month}` } }));
      await call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "Los" }, pricing: "fixed", priceCents: 2000 });
      const p = await json<{ id: string }>(
        call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-0${month}-10T20:00:00+01:00`, venueId, seatingPlanId: planId }),
      );
      expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
      ids.push(p.id);
    }
    const sub = await json<{ id: string; slug: string; rates: { id: string }[] }>(
      call("POST", "/subscriptions", {
        name: { nl: "Seizoen" },
        performanceIds: ids,
        rates: [{ name: { nl: "Volwassene" }, priceCents: 5000 }],
      }),
    );
    expect((await call("PATCH", `/subscriptions/${sub.id}`, { status: "published" })).status).toBe(200);
    await discount({ kind: "amount", value: 1000, allTickets: false, targets: { subscriptionIds: [sub.id] }, minDates: 3 });
    // Two seats are two tickets, not six.
    await discount({ name: { nl: "Groep" }, value: 90, minTickets: 3 });
    const cart = await holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1", "a2"] });
    expect(cart).toMatchObject({ totalCents: 8000, discounts: [{ amountCents: 2000 }] });
    expect(await quoteCheckout({ token: cart.token!, choices: [] })).toMatchObject({ subtotalCents: 10000, totalCents: 8000 });
    expect((await buy(cart.token!, { expectedTotalCents: 8000 })).totalCents).toBe(8000);
    const own = await lines(await latest());
    expect(own.map((l) => l.unitPriceCents - l.discountCents - l.totalCents)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(own.map((l) => l.discountCents).sort()).toEqual([333, 333, 333, 333, 334, 334]);

    const price = await call("POST", "/box-office/price", {
      subscriptionId: sub.id,
      seats: [{ seatKey: "a3", ticketTypeId: sub.rates[0]!.id }],
    });
    expect(await json(price)).toMatchObject({ subtotalCents: 5000, totalCents: 4000 });
    const sold = await sellSubscription(
      { subscriptionId: sub.id, seats: [{ seatKey: "a3", ticketTypeId: sub.rates[0]!.id }], buyer, locale: "nl", payment: "cash" },
      SYSTEM_ACTOR,
    );
    expect(sold.totalCents).toBe(4000);
  });
});

describe("at the box office", () => {
  it("costs what the desk was shown, or is not sold", async () => {
    const { dates, typeId } = await festival();
    await discount({ code: "LEDEN", value: 20 });
    const places = [{ ticketTypeId: typeId, quantity: 2 }];
    const price = await json(call("POST", "/box-office/price", { performanceId: dates[0]!.id, places, discountCode: "leden" }));
    expect(price).toMatchObject({ subtotalCents: 2510, totalCents: 2008, code: "applied" });
    const sale = { performanceId: dates[0]!.id, places, locale: "nl", payment: "cash", buyer: {}, discountCode: "LEDEN" };
    const refused = await call("POST", "/box-office/orders", { ...sale, expectedTotalCents: 2510 });
    expect([refused.status, (await json(refused)).code]).toEqual([409, "price_changed"]);
    const sold = await call("POST", "/box-office/orders", { ...sale, expectedTotalCents: 2008 });
    expect([sold.status, (await json(sold)).totalCents]).toEqual([201, 2008]);
    const wrong = await call("POST", "/box-office/orders", { ...sale, discountCode: "NIETS" });
    expect((await json(wrong)).code).toBe("discount_code_rejected");
  });
});

describe("managing discounts", () => {
  it("refuses a code twice, an impossible value, and one for nothing", async () => {
    await discount({ code: "LEDEN" });
    const post = async (body: object) => {
      const res = await call("POST", "/discounts", { name: { nl: "X" }, kind: "percentage", value: 10, ...body });
      return [res.status, (await json<{ code: string }>(res)).code];
    };
    expect(await post({ code: "leden" })).toEqual([409, "discount_code_taken"]);
    expect(await post({ code: "a b" })).toEqual([400, "invalid_request"]);
    expect(await post({ value: 101 })).toEqual([400, "invalid_request"]);
    expect(await post({ allTickets: false })).toEqual([400, "invalid_request"]);
    expect(await post({ validFrom: `${year}-02-01T00:00:00Z`, validUntil: `${year}-01-01T00:00:00Z` })).toEqual([400, "invalid_request"]);
    expect(await post({ allTickets: false, targets: { eventIds: ["019e0000-0000-7000-8000-000000000000"] } })).toEqual([
      409,
      "discount_target_not_found",
    ]);
  });

  it("needs the permission, and is in the audit trail by name", async () => {
    const { ev } = await festival();
    const made = await discount({ allTickets: false, targets: { eventIds: [ev.id] } });
    const scanner = await signInAs("scanner");
    expect((await apiCall(api, "GET", "/discounts", { cookie: scanner })).status).toBe(403);
    expect((await apiCall(api, "GET", "/discounts")).status).toBe(401);
    const [row] = await db().select().from(auditLog).where(eq(auditLog.entityId, made.id));
    expect(row).toMatchObject({ action: "discount.create", changes: { onlyFor: { to: ["Festival"] }, percentage: { to: 10 } } });
  });
});
