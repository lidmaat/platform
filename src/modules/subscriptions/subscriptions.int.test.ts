import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { emailLog, order, orderLine, performanceSeat, refund, seat, ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import {
  cancelPerformance,
  checkout,
  type CheckoutInput,
  eventSales,
  expireCarts,
  findOrder,
  getCart,
  getHall,
  holdSeats,
  holdSubscription,
  listOrders,
  releaseSeats,
  scanQr,
  sellAtBoxOffice,
  sellSubscription,
  ticketQr,
} from "@/modules/orders";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { rowPlan } from "@test/shop";
import {
  findSubscriptionPage,
  listRenewals,
  listOpenSubscriptions,
  releaseRenewals,
  remindRenewals,
  startRenewal,
  subscriptionUnavailable,
} from "./index";

// A subscription: one seat on a list of dates, taken on all of them or on none, and an ordinary ticket on each.

const api = createApi();
const year = new Date().getFullYear() + 1;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });
const buyer = { firstName: "An", lastName: "Peeters", email: "an@example.com", phone: null };
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
let admin: string;
let venueId: string;
let planId: string;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  venueId = (await json<{ id: string }>(call("POST", "/venues", { name: "Zaal" }))).id;
  planId = await rowPlan(admin, venueId);
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

/** A published event with one date in the hall. */
async function show(title: string, startsAt: string) {
  const ev = await json<{ id: string }>(call("POST", "/events", { title: { nl: title } }));
  const type = await json<{ id: string }>(
    call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "Los" }, pricing: "fixed", priceCents: 2000 }),
  );
  const p = await json<{ id: string }>(call("POST", `/events/${ev.id}/performances`, { startsAt, venueId, seatingPlanId: planId }));
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { eventId: ev.id, performanceId: p.id, typeId: type.id };
}

type Sub = { id: string; slug: string; status: string; locked: boolean; sold: number; rates: { id: string }[] };

/** Three shows in one hall, and a subscription for them: € 100 for an adult, € 50 for the young, at the desk € 1. */
async function season(start = 9, body: object = {}) {
  const shows = [
    await show("Hamlet", `${year}-0${start - 6}-02T20:00:00+01:00`),
    await show("Macbeth", `${year}-0${start - 5}-06T20:00:00+02:00`),
    await show("Othello", `${year}-0${start - 4}-04T20:00:00+02:00`),
  ];
  const sub = await json<Sub>(
    call("POST", "/subscriptions", {
      name: { nl: "Seizoen" },
      performanceIds: shows.map((s) => s.performanceId),
      rates: [
        { name: { nl: "Volwassene" }, priceCents: 10000 },
        { name: { nl: "Jongere" }, priceCents: 5000 },
        { name: { nl: "Vrijwilliger" }, priceCents: 100, visibility: "box_office_only" },
      ],
      ...body,
    }),
  );
  expect((await call("PATCH", `/subscriptions/${sub.id}`, { status: "published" })).status).toBe(200);
  return {
    shows,
    ids: shows.map((s) => s.performanceId),
    sub,
    adult: sub.rates[0]!.id,
    young: sub.rates[1]?.id ?? "",
    desk: sub.rates[2]?.id ?? "",
  };
}

/** The status of a seat on each of these dates. */
async function statuses(ids: string[], key: string) {
  const rows = await db()
    .select({ id: performanceSeat.performanceId, status: performanceSeat.status })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(and(inArray(performanceSeat.performanceId, ids), eq(seat.seatKey, key)));
  return ids.map((id) => rows.find((r) => r.id === id)!.status);
}

const order_ = (token: string, more: Partial<CheckoutInput> = {}, now?: Date) =>
  checkout({ token, buyer, locale: "nl", choices: [], ...more }, now);
const sell = (subscriptionId: string, seats: { seatKey: string; ticketTypeId: string }[], who = buyer, now?: Date) =>
  sellSubscription({ subscriptionId, seats, buyer: who, locale: "nl", payment: "cash" }, SYSTEM_ACTOR, now);

describe("a subscription for staff", () => {
  it("needs two dates in one plan, a rate and published events", async () => {
    const { ids, sub } = await season();
    const code = async (body: object) =>
      (await json<{ code: string }>(call("POST", "/subscriptions", { name: { nl: "X" }, ...body }))).code;
    expect(await code({ performanceIds: [ids[0], ids[0]] })).toBe("subscription_dates_invalid");
    const otherPlan = await rowPlan(admin, venueId);
    const ev = await json<{ id: string }>(call("POST", "/events", { title: { nl: "Ander" } }));
    const other = await json<{ id: string }>(
      call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-05-01T20:00:00+02:00`, venueId, seatingPlanId: otherPlan }),
    );
    expect(await code({ performanceIds: [ids[0], other.id] })).toBe("subscription_dates_invalid");
    expect(await code({ performanceIds: ids, salesStartAt: `${year}-01-02T00:00:00Z`, salesEndAt: `${year}-01-01T00:00:00Z` })).toBe(
      "subscription_period",
    );
    const bare = await json<Sub>(call("POST", "/subscriptions", { name: { nl: "Seizoen" }, performanceIds: ids }));
    expect(bare.slug).not.toBe(sub.slug);
    expect((await json<{ code: string }>(call("PATCH", `/subscriptions/${bare.id}`, { status: "published" }))).code).toBe(
      "subscription_not_ready",
    );
  });

  it("keeps its dates once ordered, and keeps the date in its hall", async () => {
    const { ids, sub, shows, adult, young } = await season();
    // The rates are no ticket types of the event.
    const own = await json<{ ticketTypes: unknown[] }>(call("GET", `/events/${shows[0]!.eventId}`));
    expect(own.ticketTypes).toHaveLength(1);
    const code = async (method: string, path: string, body?: object) => (await json<{ code?: string }>(call(method, path, body))).code;
    expect(await code("PATCH", `/performances/${ids[0]}`, { seatingPlanId: null, capacity: 5 })).toBe("performance_in_subscription");
    expect(await code("POST", `/events/${shows[0]!.eventId}/status`, { status: "draft" })).toBe("performance_in_subscription");

    await sell(sub.id, [{ seatKey: "a1", ticketTypeId: adult }]);
    expect(await code("PATCH", `/subscriptions/${sub.id}`, { performanceIds: ids.slice(1) })).toBe("subscription_has_orders");
    expect(await code("PATCH", `/subscriptions/${sub.id}`, { status: "draft" })).toBe("subscription_has_orders");
    expect(await code("DELETE", `/subscriptions/${sub.id}`)).toBe("subscription_has_orders");
    const rate = { name: { nl: "V" }, priceCents: 12000 };
    expect(await code("PATCH", `/subscriptions/${sub.id}`, { rates: [{ id: young, ...rate }] })).toBe("subscription_has_orders");
    const saved = await json<Sub>(call("PATCH", `/subscriptions/${sub.id}`, { rates: [{ id: adult, ...rate }], performanceIds: ids }));
    expect(saved).toMatchObject({ locked: true, sold: 1, rates: [{ id: adult, priceCents: 12000 }] });
  });
});

describe("holding seats", () => {
  it("takes a seat on every date or on none, and changes them together", async () => {
    const { ids, sub, shows } = await season();
    const cart = await holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1", "a2"] });
    expect(cart).toMatchObject({ seats: [], totalCents: 20000, subscription: { slug: sub.slug, dates: [{}, {}, {}] } });
    expect(cart.subscription!.seats.map((s) => [s.seatKey, s.unitPriceCents])).toEqual([
      ["a1", 10000],
      ["a2", 10000],
    ]);
    expect(await statuses(ids, "a1")).toEqual(["held", "held", "held"]);
    const lines = await db().select({ cents: orderLine.totalCents }).from(orderLine);
    expect(lines.map((l) => l.cents).sort()).toEqual([3333, 3333, 3333, 3333, 3334, 3334]);

    const changed = await holdSubscription({ token: cart.token!, slug: sub.slug, seatKeys: ["a2", "a3"] });
    expect(changed.subscription!.seats.map((s) => s.seatKey)).toEqual(["a2", "a3"]);
    expect(changed.expiresAt).toEqual(cart.expiresAt);
    expect(await statuses(ids, "a1")).toEqual(["available", "available", "available"]);

    // A seat that is gone on one date is not for sale at all, and nothing changes.
    await holdSeats({ token: null, performanceId: ids[1]!, seatKeys: ["a5"], allowSingles: true });
    const refused = await failure(holdSubscription({ token: cart.token!, slug: sub.slug, seatKeys: ["a2", "a5"] }));
    expect([refused.code, refused.problems]).toEqual(["seat_taken", [{ path: "a5", message: "taken" }]]);
    expect(await statuses(ids, "a5")).toEqual(["available", "held", "available"]);
    expect((await getCart(cart.token!))!.subscription!.seats).toHaveLength(2);
    const page = (await findSubscriptionPage(sub.slug))!;
    expect(page).toMatchObject({ sale: "open", rates: [{}, {}] });
    expect(await subscriptionUnavailable(page.dates)).toEqual({ a2: "held", a3: "held", a5: "held" });

    // One basket holds one thing, and a single date cannot be taken off.
    const token = cart.token!;
    expect((await failure(holdSeats({ token, performanceId: ids[0]!, seatKeys: ["a6"] }))).code).toBe("cart_other_event");
    expect((await failure(releaseSeats(token, ids[0]!, ["a2"]))).code).toBe("cart_other_event");
    const single = await holdSeats({ token: null, performanceId: shows[0]!.performanceId, seatKeys: ["a6"], allowSingles: true });
    expect((await failure(holdSubscription({ token: single.token!, slug: sub.slug, seatKeys: ["a1"] }))).code).toBe("cart_other_event");

    await holdSubscription({ token, slug: sub.slug, seatKeys: [] });
    expect(await statuses(ids, "a2")).toEqual(["available", "available", "available"]);
  });

  it("gives a seat to one of two buyers who want it at once", async () => {
    const { ids, sub } = await season();
    for (let round = 0; round < 5; round++) {
      const results = await Promise.allSettled([
        holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1", "a2", "a3"] }),
        holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a3", "a2"] }),
        holdSeats({ token: null, performanceId: ids[2]!, seatKeys: ["a2", "a3"], allowSingles: true }),
      ]);
      const failed = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as { code: string }).code] : []));
      expect(failed).toEqual(["seat_taken", "seat_taken"]);
      await db()
        .update(order)
        .set({ expiresAt: new Date(0) });
      await db()
        .update(performanceSeat)
        .set({ holdExpiresAt: new Date(0) })
        .where(eq(performanceSeat.status, "held"));
      await expireCarts();
    }
    expect(await statuses(ids, "a2")).toEqual(["available", "available", "available"]);
  });

  it("follows the sales period, and stops when the first date starts", async () => {
    const { ids, sub } = await season(9, { salesStartAt: `${year}-01-10T00:00:00Z` });
    const hold = (now: string) => holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1"] }, new Date(now));
    expect((await failure(hold(`${year}-01-09T00:00:00Z`))).code).toBe("subscription_not_on_sale");
    expect((await hold(`${year}-01-10T00:00:00Z`)).totalCents).toBe(10000);
    expect((await failure(hold(`${year}-03-02T19:00:00Z`))).code).toBe("subscription_not_on_sale");
    expect((await listOpenSubscriptions())[0]).toMatchObject({ slug: sub.slug, sale: "not_started", dates: 3 });
    // Without the date that was cancelled, for the same price.
    await cancelPerformance(ids[0]!, { refund: false }, SYSTEM_ACTOR);
    const cart = await hold(`${year}-03-02T19:00:00Z`);
    expect([cart.totalCents, cart.subscription!.dates.length]).toEqual([10000, 2]);
  });
});

describe("an order for a subscription", () => {
  it("has one payment, a ticket per date, and opens the door on each", async () => {
    const { ids, sub, shows, young } = await season();
    const cart = await holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1", "a2"] });
    const token = cart.token!;
    const subscriptionSeats = [{ seatKey: "a2", ticketTypeId: young }];
    expect((await failure(order_(token, { subscriptionSeats, expectedTotalCents: 20000 }))).problems).toEqual([
      { path: "totalCents", message: "15000" },
    ]);
    const placed = await order_(token, { subscriptionSeats, expectedTotalCents: 15000 });
    expect(placed).toMatchObject({ status: "pending_payment", totalCents: 15000 });
    const view = (await findOrder(token))!;
    expect(view.lines).toMatchObject([
      { eventTitle: { nl: "Seizoen" }, priceCents: 10000, passDates: [{}, {}, {}], subscriptionSlug: sub.slug },
      { priceCents: 5000, seat: { label: "2" } },
    ]);

    // Not paid in time: everything is free again, and the mail leads back to the subscription.
    const end = new Date(placed.expiresAt.getTime() + 1);
    await expireCarts(end);
    expect(await statuses(ids, "a1")).toEqual(["available", "available", "available"]);

    const sold = await sell(sub.id, [{ seatKey: "a1", ticketTypeId: young }]);
    expect(await statuses(ids, "a1")).toEqual(["sold", "sold", "sold"]);
    const tickets = await db().select().from(ticket);
    expect(tickets.map((t) => t.performanceId).sort()).toEqual([...ids].sort());
    const userId = (await db().select({ id: user.id }).from(user))[0]!.id;
    const door = new Date(`${year}-04-06T17:30:00Z`);
    const scan = (performanceId: string, t = tickets.find((x) => x.performanceId === ids[1])!) =>
      scanQr({ qr: ticketQr(t.code), performanceId, userId, scannedAt: door }, door);
    expect((await scan(ids[1]!)).result).toBe("ok");
    expect((await scan(ids[1]!)).result).toBe("duplicate");
    expect((await scan(ids[2]!)).result).toBe("wrong_performance");
    expect((await getHall(ids[1]!))!.counts).toMatchObject({ sold: 1, checkedIn: 1, free: 5 });
    // Its share counts for each event, the whole for none.
    expect(await Promise.all(shows.map(async (s) => (await eventSales(s.eventId)).revenueCents))).toEqual([1667, 1667, 1666]);
    expect((await listOrders({ q: sold.number }, 1)).orders[0]).toMatchObject({ eventTitle: { nl: "Seizoen" }, totalCents: 5000 });
  });

  it("asks a name per seat, and puts it on every ticket", async () => {
    const { sub } = await season(9, { rates: [{ name: { nl: "Op naam" }, priceCents: 3, requiresAttendeeName: true }] });
    const { token } = await holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1"] });
    expect((await failure(order_(token!))).code).toBe("attendee_names_required");
    await order_(token!, { subscriptionSeats: [{ seatKey: "a1", ticketTypeId: sub.rates[0]!.id, attendeeName: "Bo" }] });
    const lines = await db().select().from(orderLine);
    expect(lines.map((l) => [l.attendeeNames, l.totalCents])).toEqual([
      [["Bo"], 1],
      [["Bo"], 1],
      [["Bo"], 1],
    ]);
  });

  it("pays back only the date that was cancelled", async () => {
    const { ids, sub, adult } = await season();
    const { id } = await sell(sub.id, [{ seatKey: "a1", ticketTypeId: adult }]);
    const result = await cancelPerformance(ids[0]!, { refund: true }, SYSTEM_ACTOR);
    expect(result).toMatchObject({ orders: 1, failed: 0, refundedCents: 0 });
    const valid = await db().select().from(ticket).where(eq(ticket.status, "valid"));
    expect(valid.map((t) => t.performanceId).sort()).toEqual(ids.slice(1).sort());
    expect((await db().select().from(order).where(eq(order.id, id)))[0]!.status).toBe("confirmed");
    const recorded = await apiCall(api, "GET", `/orders/${id}`, { cookie: admin });
    expect((await json<{ payments: { refundableCents: number }[] }>(recorded)).payments[0]!.refundableCents).toBe(3334);
    expect(await db().select().from(refund)).toHaveLength(0);
  });

  it("is refused at checkout when a date was cancelled since", async () => {
    const { ids, sub } = await season();
    const { token } = await holdSubscription({ token: null, slug: sub.slug, seatKeys: ["a1"] });
    await cancelPerformance(ids[2]!, { refund: false }, SYSTEM_ACTOR);
    expect((await failure(order_(token!))).code).toBe("subscription_not_on_sale");
    await holdSubscription({ token: token!, slug: sub.slug, seatKeys: ["a1"] });
    expect((await order_(token!)).totalCents).toBe(10000);
    expect(await statuses(ids, "a1")).toEqual(["held", "held", "available"]);
  });

  it("is sold at the desk with blocked seats and desk rates, all dates or none", async () => {
    const { ids, sub, desk, adult, shows } = await season();
    await call("POST", `/performances/${ids[1]}/seats/block`, { seatKeys: ["a1"], reason: "Regie" });
    expect((await sell(sub.id, [{ seatKey: "a1", ticketTypeId: desk }])).totalCents).toBe(100);
    await sellAtBoxOffice(
      {
        performanceId: ids[2]!,
        seats: [{ seatKey: "a3", ticketTypeId: shows[2]!.typeId }],
        places: [],
        buyer,
        locale: "nl",
        payment: "cash",
        allowSingles: true,
      },
      SYSTEM_ACTOR,
    );
    expect((await failure(sell(sub.id, [{ seatKey: "a3", ticketTypeId: adult }]))).code).toBe("seat_taken");
    expect(await statuses(ids, "a3")).toEqual(["available", "available", "sold"]);
    const started = new Date(`${year}-03-02T19:00:00Z`);
    expect((await failure(sell(sub.id, [{ seatKey: "a4", ticketTypeId: adult }], buyer, started))).code).toBe("subscription_not_on_sale");
    const viaApi = await call("POST", "/box-office/subscriptions", {
      subscriptionId: sub.id,
      seats: [{ seatKey: "a4", ticketTypeId: adult }],
      buyer: {},
      locale: "nl",
      payment: "cash",
    });
    expect([viaApi.status, (await json<{ status: string }>(viaApi)).status]).toEqual([201, "confirmed"]);
  });
});

describe("renewing", () => {
  /** Last season (An has a1 and a2, Bo a3), and the next one where An and Bo may keep them for an hour. */
  async function renewal() {
    const old = await season(7);
    await sell(old.sub.id, [
      { seatKey: "a1", ticketTypeId: old.adult },
      { seatKey: "a2", ticketTypeId: old.adult },
    ]);
    await sell(old.sub.id, [{ seatKey: "a3", ticketTypeId: old.young }], { ...buyer, firstName: "Bo", email: "bo@example.com" });
    const next = await season(9);
    return { old, next, until: later(60) };
  }
  const links = async (id: string) => {
    const rows = await listRenewals(id);
    return { an: rows.find((r) => r.buyerName.startsWith("An"))!, bo: rows.find((r) => r.buyerName.startsWith("Bo"))! };
  };

  it("keeps the seats for who had them, and sells them with their link only", async () => {
    const { old, next, until } = await renewal();
    // Bo's seat is gone on one of the new dates.
    await holdSeats({ token: null, performanceId: next.ids[0]!, seatKeys: ["a3"], allowSingles: true });
    const started = await startRenewal(next.sub.id, { fromId: old.sub.id, until }, SYSTEM_ACTOR);
    expect(started).toMatchObject({ renewals: 1, seats: 2, mailed: 1, missed: [{ buyerName: "Bo Peeters", seats: [{ seatKey: "a3" }] }] });
    expect(await statuses(next.ids, "a1")).toEqual(["blocked", "blocked", "blocked"]);
    // A block by the staff leaves them: with another reason they would no longer be kept for their renewal.
    const block = call("POST", `/performances/${next.ids[0]}/seats/block`, { seatKeys: ["a1", "a4"], reason: "Regie" });
    expect(await json(block)).toMatchObject({ changed: 1, skipped: 1 });
    const mails = await db().select().from(emailLog).where(eq(emailLog.template, "subscriptionRenewal"));
    expect(mails.map((m) => m.toEmail)).toEqual(["an@example.com"]);
    expect(await remindRenewals(next.sub.id, SYSTEM_ACTOR)).toBe(1);

    const { an } = await links(next.sub.id);
    const slug = next.sub.slug;
    expect((await failure(holdSubscription({ token: null, slug, seatKeys: ["a1"] }))).code).toBe("seat_taken");
    const nonsense = { token: null, slug, seatKeys: ["a1"], renewalToken: "x".repeat(43) };
    expect((await failure(holdSubscription(nonsense))).code).toBe("renewal_not_found");
    const mine = { token: null, slug, renewalToken: an.token! };
    expect((await failure(holdSubscription({ ...mine, seatKeys: ["a4"] }))).code).toBe("seat_not_found");

    // A basket that runs out gives the seats back to An, not to everyone.
    const first = await holdSubscription({ ...mine, seatKeys: ["a1", "a2"] });
    expect((await failure(holdSubscription({ ...mine, seatKeys: ["a1"] }))).code).toBe("seat_taken");
    const over = new Date(first.expiresAt.getTime() + 1);
    expect((await failure(holdSubscription({ token: null, slug, seatKeys: ["a1"] }, over))).code).toBe("seat_taken");
    await expireCarts(over);
    expect(await statuses(next.ids, "a1")).toEqual(["blocked", "blocked", "blocked"]);

    // Only one of the two this time, given back from the basket, while buyers cannot order yet.
    await call("PATCH", `/subscriptions/${next.sub.id}`, { salesStartAt: later(60).toISOString() });
    const cart = await holdSubscription({ ...mine, seatKeys: ["a1", "a2"] });
    await holdSubscription({ token: cart.token!, slug, seatKeys: ["a1"] });
    expect(await statuses(next.ids, "a2")).toEqual(["blocked", "blocked", "blocked"]);
    await order_(cart.token!);
    expect((await links(next.sub.id)).an).toMatchObject({ status: "ordering", order: { number: expect.any(String) } });
    expect((await failure(holdSubscription({ ...mine, seatKeys: ["a2"] }))).code).toBe("renewal_closed");
  });

  it("frees what was not renewed after the last day; who was busy may finish", async () => {
    const { old, next, until } = await renewal();
    await startRenewal(next.sub.id, { fromId: old.sub.id, until }, SYSTEM_ACTOR);
    const { an, bo } = await links(next.sub.id);
    const slug = next.sub.slug;
    const justBefore = new Date(until.getTime() - 60_000);
    const cart = await holdSubscription({ token: null, slug, seatKeys: ["a1", "a2"], renewalToken: an.token! }, justBefore);
    expect(await releaseRenewals(justBefore)).toBe(0);
    const after = new Date(until.getTime() + 1000);
    expect(await releaseRenewals(after)).toBe(3);
    expect(await statuses(next.ids, "a3")).toEqual(["available", "available", "available"]);
    expect(await statuses(next.ids, "a1")).toEqual(["held", "held", "held"]);
    expect((await order_(cart.token!, {}, after)).totalCents).toBe(20000);
    const tooLate = { token: null, slug, seatKeys: ["a3"], renewalToken: bo.token! };
    expect((await failure(holdSubscription(tooLate, after))).code).toBe("renewal_closed");
    // An did not pay after all: free for everyone now.
    await expireCarts(new Date(cart.expiresAt.getTime() + 1));
    expect(await statuses(next.ids, "a1")).toEqual(["available", "available", "available"]);
  });

  it("can get another last day, not another subscription, and needs the same hall", async () => {
    const { old, next, until } = await renewal();
    const start = (fromId: string, at = until) => startRenewal(next.sub.id, { fromId, until: at }, SYSTEM_ACTOR);
    expect((await failure(start(next.sub.id))).code).toBe("renewal_invalid");
    expect((await failure(start(old.sub.id, later(-1)))).code).toBe("renewal_invalid");
    expect((await failure(start(old.sub.id, new Date(`${year}-12-01T00:00:00Z`)))).code).toBe("renewal_invalid");
    expect((await start(old.sub.id)).renewals).toBe(2);
    expect(await start(old.sub.id, later(120))).toMatchObject({ renewals: 0, mailed: 0, missed: [] });
    expect(await releaseRenewals(later(90))).toBe(0);
    planId = await rowPlan(admin, venueId);
    expect((await failure(start((await season(8)).sub.id))).code).toBe("renewal_invalid");
  });
});
