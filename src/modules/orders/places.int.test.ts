import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { event, order, orderLine, payment, performance, ticket, ticketType } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { simulateTestOutcome, startPayment } from "@/modules/payments";
import { findPublicPerformance, seatStateSnapshot } from "@/modules/events/public-performance";
import { findPublicEvent } from "@/modules/events/public";
import { resetDatabase, seedOrg, signInAs, apiCall, json, failure } from "@test/helpers";
import { publishedRowEvent } from "@test/shop";
import { cancelOrder, checkout, eventSales, expireCarts, getCart, getHall, sellAtBoxOffice, setPlaces } from "./index";

// Free seating: places without a seat, counted against the performance's capacity.

const api = createApi();
let admin: string;
const year = new Date().getFullYear() + 1;

const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });

/** A published event with one performance of `capacity` free places and two ticket types. */
async function freeEvent(capacity: number | null = 10, typeExtra: object = {}) {
  const eventId = (await json<{ id: string }>(call("POST", "/events", { title: { nl: `Gala ${Math.random()}` } }))).id;
  const adult = await json<{ id: string }>(
    call("POST", `/events/${eventId}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1000, ...typeExtra }),
  );
  const child = await json<{ id: string }>(call("POST", `/events/${eventId}/ticket-types`, { name: { nl: "Kind" }, pricing: "free" }));
  const p = await json<{ id: string }>(
    call("POST", `/events/${eventId}/performances`, { startsAt: `${year}-03-14T20:00:00+01:00`, capacity }),
  );
  expect((await call("POST", `/events/${eventId}/status`, { status: "published" })).status).toBe(200);
  return { eventId, performanceId: p.id, adult: adult.id, child: child.id };
}

const places = (performanceId: string, ticketTypeId: string, quantity: number, token: string | null = null, now = new Date()) =>
  setPlaces({ token, performanceId, ticketTypeId, quantity }, now);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

describe("setPlaces", () => {
  it("holds places with a timer, prices them, and changes or removes them", async () => {
    const { performanceId, adult, child } = await freeEvent();
    const now = new Date();
    const cart = await places(performanceId, adult, 2, null, now);
    expect(cart.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cart.expiresAt).toEqual(new Date(now.getTime() + 10 * 60_000));
    expect(cart.places).toMatchObject([{ ticketTypeId: adult, quantity: 2, unitPriceCents: 1000 }]);
    expect(cart.totalCents).toBe(2000);

    // Another type joins the basket and its timer; a number is the new total, not an addition.
    const later = new Date(now.getTime() + 3 * 60_000);
    const more = await places(performanceId, child, 1, cart.token, later);
    expect(more.expiresAt).toEqual(cart.expiresAt);
    const fewer = await places(performanceId, adult, 1, cart.token, later);
    expect(fewer.places.map((p) => [p.ticketTypeId, p.quantity])).toEqual([
      [adult, 1],
      [child, 1],
    ]);
    expect(fewer.totalCents).toBe(1000);

    const gone = await places(performanceId, adult, 0, cart.token, later);
    expect(gone.places.map((p) => p.ticketTypeId)).toEqual([child]);
    expect((await getCart(cart.token!, later))!.places).toHaveLength(1);
  });

  it("lets a buyer empty their basket of a date whose sale ended", async () => {
    const { performanceId, adult, child } = await freeEvent();
    const cart = await places(performanceId, adult, 2);
    await places(performanceId, child, 1, cart.token);
    await db()
      .update(performance)
      .set({ salesEndAt: new Date(Date.now() - 1000) })
      .where(eq(performance.id, performanceId));
    expect(await failure(places(performanceId, adult, 1, cart.token))).toMatchObject({ code: "performance_not_on_sale" });
    expect((await places(performanceId, adult, 0, cart.token)).places).toMatchObject([{ ticketTypeId: child }]);
  });

  it("lets a buyer take a ticket type out that is no longer sold", async () => {
    const { performanceId, adult, child } = await freeEvent();
    const cart = await places(performanceId, adult, 2);
    await places(performanceId, child, 1, cart.token);
    await db().update(ticketType).set({ visibility: "box_office_only" }).where(eq(ticketType.id, adult));
    expect((await places(performanceId, adult, 0, cart.token)).places).toMatchObject([{ ticketTypeId: child }]);
  });

  it("refuses more than what is left and says how many are", async () => {
    const { performanceId, adult } = await freeEvent(5);
    await places(performanceId, adult, 3);
    const refused = await failure(places(performanceId, adult, 3));
    expect(refused.code).toBe("places_not_available");
    expect(refused.problems).toEqual([{ path: "places", message: "2" }]);
    expect((await places(performanceId, adult, 2)).places[0]!.quantity).toBe(2);
    expect((await failure(places(performanceId, adult, 1))).code).toBe("places_not_available");
  });

  it("gives the place of a cancelled ticket back", async () => {
    const { performanceId, adult } = await freeEvent(3);
    const cart = await places(performanceId, adult, 3);
    await checkout({
      token: cart.token!,
      buyer: { firstName: "A", lastName: "B", email: "a@example.com", phone: null },
      locale: "nl",
      choices: [],
    });
    await startPayment(cart.token!, (t) => `/t/${t}`);
    await simulateTestOutcome((await db().select().from(payment))[0]!.providerPaymentId!, "paid");
    expect((await failure(places(performanceId, adult, 1))).code).toBe("places_not_available");

    const [first] = await db().select().from(ticket);
    const [theOrder] = await db().select().from(order);
    await cancelOrder(theOrder!.id, { ticketIds: [first!.id] }, SYSTEM_ACTOR);
    expect((await places(performanceId, adult, 1)).places[0]!.quantity).toBe(1);
    // That basket holds it now: one place came back, not more.
    expect((await failure(places(performanceId, adult, 1))).problems).toEqual([{ path: "places", message: "0" }]);
  });

  it("counts sold places and baskets, but not baskets whose time is over", async () => {
    const { performanceId, adult } = await freeEvent(4);
    const first = await places(performanceId, adult, 2);
    // Paid: no longer a basket, still taken.
    await db()
      .update(order)
      .set({ status: "confirmed", buyerFirstName: "A", buyerLastName: "B", buyerEmail: "a@example.com" })
      .where(eq(order.status, "cart"));
    expect(first.places).toHaveLength(1);
    const second = await places(performanceId, adult, 2);
    expect((await failure(places(performanceId, adult, 1))).code).toBe("places_not_available");
    // The second basket runs out (the sweeper has not run): its places can be taken at once.
    const later = new Date(Date.now() + 11 * 60_000);
    expect((await places(performanceId, adult, 2, null, later)).places[0]!.quantity).toBe(2);
    expect(second.places).toHaveLength(1);
  });

  it("lets exactly the capacity through when 50 buyers want places at once", async () => {
    const { performanceId, adult } = await freeEvent(10);
    const results = await Promise.allSettled(Array.from({ length: 50 }, () => places(performanceId, adult, 1)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    for (const r of results) if (r.status === "rejected") expect((r.reason as DomainError).code).toBe("places_not_available");
    const lines = await db().select().from(orderLine);
    expect(lines.reduce((n, l) => n + l.quantity, 0)).toBe(10);
  });

  it("keeps to the limits of the ticket type and of one order", async () => {
    const { performanceId, adult } = await freeEvent(50, { maxPerOrder: 3 });
    expect((await failure(places(performanceId, adult, 4))).code).toBe("cart_full");
    expect((await places(performanceId, adult, 3)).places[0]!.quantity).toBe(3);
    const { performanceId: other, adult: free } = await freeEvent(50);
    expect((await failure(places(other, free, 11))).code).toBe("cart_full");
  });

  it("cannot hold places of a performance with a seating plan", async () => {
    const seated = await publishedRowEvent(admin);
    expect((await failure(places(seated.performanceId, seated.typeIds[0]!, 1))).code).toBe("places_not_for_sale");
  });

  it("sells without a limit when the capacity is empty, and says so everywhere", async () => {
    const { eventId, performanceId, adult } = await freeEvent(null);
    const { slug, performances } = await json<{ slug: string; performances: { slug: string }[] }>(call("GET", `/events/${eventId}`));
    const date = performances[0]!.slug;
    for (let i = 0; i < 3; i++) await places(performanceId, adult, 10);
    expect(await seatStateSnapshot(slug, date)).toMatchObject({ freePlaces: null, availability: "available" });
    expect(await findPublicPerformance(slug, date)).toMatchObject({ freePlaces: null, performance: { numbered: false } });
    expect((await eventSales(eventId)).performances.get(performanceId)).toMatchObject({ free: null });
    expect((await getHall(performanceId))!.counts).toMatchObject({ held: 30, free: null });
    const buyer = { firstName: "A", lastName: "B", email: null, phone: null };
    const sale = {
      performanceId,
      seats: [],
      places: [{ ticketTypeId: adult, quantity: 50 }],
      buyer,
      locale: "nl",
      payment: "cash",
    } as const;
    expect(await sellAtBoxOffice(sale, SYSTEM_ACTOR)).toMatchObject({ status: "confirmed" });
  });

  it("still keeps a ticket type's own maximum when places are unlimited", async () => {
    const { performanceId, adult } = await freeEvent(null, { maxPerPerformance: 3 });
    await places(performanceId, adult, 2);
    expect((await failure(places(performanceId, adult, 2))).problems).toEqual([{ path: "places", message: "1" }]);
  });

  it("tells buyers how many places are left, and how the performance stands", async () => {
    const { eventId, performanceId, adult } = await freeEvent(4);
    const slug = (await json<{ slug: string }>(call("GET", `/events/${eventId}`))).slug;
    const date = (await findPublicEvent(slug)) as Exclude<Awaited<ReturnType<typeof findPublicEvent>>, { redirect: string } | null>;
    const perf = date.performances[0]!.slug;
    const left = async () => ((await findPublicPerformance(slug, perf)) as { freePlaces: number | null }).freePlaces;
    expect(await left()).toBe(4);
    const cart = await places(performanceId, adult, 3);
    expect(await left()).toBe(1);
    expect(await seatStateSnapshot(slug, perf)).toMatchObject({ freePlaces: 1, availability: "available", unavailable: {} });
    await places(performanceId, adult, 4, cart.token);
    expect(await seatStateSnapshot(slug, perf)).toMatchObject({ freePlaces: 0, availability: "all_held" });
  });

  it("gives places back when a basket ends", async () => {
    const { performanceId, adult } = await freeEvent(5);
    const cart = await places(performanceId, adult, 4);
    expect(await expireCarts(new Date(cart.expiresAt.getTime() + 1000))).toBe(1);
    expect(await getCart(cart.token!)).toBeNull();
    expect((await places(performanceId, adult, 5)).places[0]!.quantity).toBe(5);
  });
});

describe("an event with orders", () => {
  const buyer = { firstName: "A", lastName: "B", email: "a@example.com", phone: null };
  const status = async (res: Response) => [res.status, (await json<{ code: string }>(res)).code];

  it("checks every date of a basket at checkout, not only the first", async () => {
    const { eventId, performanceId, adult } = await freeEvent();
    expect((await call("POST", `/events/${eventId}/status`, { status: "draft" })).status).toBe(200);
    const later = await json<{ id: string }>(
      call("POST", `/events/${eventId}/performances`, { startsAt: `${year}-03-15T20:00:00+01:00`, capacity: 10 }),
    );
    expect((await call("POST", `/events/${eventId}/status`, { status: "published" })).status).toBe(200);
    const cart = await places(performanceId, adult, 1);
    await places(later.id, adult, 1, cart.token);
    expect((await call("PATCH", `/performances/${later.id}`, { status: "cancelled" })).status).toBe(200);

    const refused = await failure(checkout({ token: cart.token!, buyer, locale: "nl", choices: [] }));
    expect(refused.code).toBe("performance_not_on_sale");
  });

  it("does not go back to draft, and cannot be removed", async () => {
    const { eventId, performanceId, adult } = await freeEvent();
    const cart = await places(performanceId, adult, 1);
    await checkout({ token: cart.token!, buyer, locale: "nl", choices: [] });

    expect(await status(await call("POST", `/events/${eventId}/status`, { status: "draft" }))).toEqual([409, "event_has_orders"]);

    // A draft that got orders before this rule: removing says why instead of failing.
    await db().update(event).set({ status: "draft" }).where(eq(event.id, eventId));
    for (const path of [`/performances/${performanceId}`, `/ticket-types/${adult}`, `/events/${eventId}`]) {
      expect(await status(await call("DELETE", path))).toEqual([409, "event_has_orders"]);
    }
  });

  it("goes back to draft once its baskets ran out", async () => {
    const { eventId, performanceId, adult } = await freeEvent();
    await places(performanceId, adult, 1);
    await expireCarts(new Date(Date.now() + 11 * 60_000));
    expect((await call("POST", `/events/${eventId}/status`, { status: "draft" })).status).toBe(200);
  });
});
