import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { emailLog, order, payment, performanceSeat, seat, ticket } from "@/db/schema";
import { findOrder } from "@/modules/orders";
import { simulateTestOutcome, startPayment } from "@/modules/payments";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { apiCall, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";

// Selling at the box office (design doc 05 §7): one call makes the order, paid in cash, by app, or free.

const api = createApi();
const call = (cookie: string, method: string, path: string, body?: object) => apiCall(api, method, path, { cookie, body });
const year = new Date().getFullYear() + 1;
let admin: string;
let performanceId: string;
let adult: string;
let free: string;
let keys: string[];

const buyer = { firstName: "Mia", lastName: "Claes", email: "mia@example.com" };
const sell = (cookie: string, body: object) =>
  call(cookie, "POST", "/box-office/orders", { performanceId, locale: "nl", payment: "cash", buyer, ...body });
const tokenOf = (orderPage: string) => orderPage.split("/").pop()!;
const statusOf = async (key: string) => (await db().select().from(performanceSeat)).find((s) => s.seatId === seatIds.get(key))?.status;
let seatIds: Map<string, string>;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  const shop = await publishedRowEvent(admin, [
    { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 },
    { name: { nl: "Vrijkaart" }, pricing: "free", visibility: "box_office_only" },
  ]);
  performanceId = shop.performanceId;
  [adult, free] = shop.typeIds as [string, string];
  keys = await seatKeysOf(performanceId);
  seatIds = new Map(
    (
      await db()
        .select({ id: performanceSeat.seatId, key: seat.seatKey })
        .from(performanceSeat)
        .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    ).map((r) => [r.key, r.id]),
  );
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("POST /box-office/orders", () => {
  it("makes a sale once when the same request comes again", async () => {
    const body = { seats: [{ seatKey: keys[0], ticketTypeId: adult }], requestId: "a-random-request-id" };
    const [first, again] = await Promise.all([sell(admin, body), sell(admin, body)]);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(await again.json()).toEqual(await first.json());
    expect(await db().select().from(order)).toHaveLength(1);
    expect((await sell(admin, { ...body, requestId: "another-request-id" })).status).toBe(409);
  });

  it("does not call a sale that was cancelled since a success", async () => {
    const body = { seats: [{ seatKey: keys[0], ticketTypeId: adult }], requestId: "a-random-request-id" };
    await sell(admin, body);
    await db().update(order).set({ status: "cancelled" });
    const again = await sell(admin, body);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "order_not_payable" });
  });

  it("sells seats for cash: confirmed at once, tickets made, the money recorded with who took it", async () => {
    const res = await sell(admin, {
      seats: [
        { seatKey: keys[0], ticketTypeId: adult },
        { seatKey: keys[1], ticketTypeId: free },
      ],
    });
    expect(res.status).toBe(201);
    const sold = await res.json();
    expect(sold).toMatchObject({ status: "confirmed", totalCents: 1250, number: expect.stringMatching(/^\d{4}-\d+$/) });

    expect(await db().select().from(order)).toMatchObject([{ channel: "box_office", status: "confirmed", buyerEmail: "mia@example.com" }]);
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect(await statusOf(keys[0]!)).toBe("sold");
    expect(await db().select().from(payment)).toMatchObject([
      { provider: "cash", status: "paid", amountCents: 1250, receivedByUserId: expect.any(String) },
    ]);
    expect(await db().select().from(emailLog).where(eq(emailLog.template, "orderConfirmed"))).toHaveLength(1);
    // The buyer's page works with the link the box office got.
    expect((await findOrder(tokenOf(sold.orderPage)))!.tickets).toHaveLength(2);
    expect((await (await call(admin, "GET", "/audit?group=order")).json()).events).toMatchObject([{ action: "order.create" }]);
  });

  it("needs no e-mail address: then no mail goes out", async () => {
    const res = await sell(admin, { seats: [{ seatKey: keys[0], ticketTypeId: adult }], buyer: { firstName: "Mia", lastName: "Claes" } });
    expect(res.status).toBe(201);
    expect(await db().select().from(order)).toMatchObject([{ status: "confirmed", buyerEmail: null }]);
    expect(await db().select().from(emailLog)).toHaveLength(0);
  });

  it("confirms an order with nothing to pay without a payment", async () => {
    const res = await sell(admin, { seats: [{ seatKey: keys[0], ticketTypeId: free }], payment: "online" });
    expect(await res.json()).toMatchObject({ status: "confirmed", totalCents: 0 });
    expect(await db().select().from(payment)).toHaveLength(0);
  });

  it("lets the buyer pay online on their order page; the seats are held until then", async () => {
    const res = await sell(admin, { seats: [{ seatKey: keys[0], ticketTypeId: adult }], payment: "online" });
    const sold = await res.json();
    expect(sold).toMatchObject({ status: "pending_payment", totalCents: 1250 });
    expect(await statusOf(keys[0]!)).toBe("held");

    const token = tokenOf(sold.orderPage);
    await startPayment(token, (t) => `/t/${t}`);
    await simulateTestOutcome((await db().select().from(payment))[0]!.providerPaymentId!, "paid");
    expect((await findOrder(token))!.status).toBe("confirmed");
    expect(await statusOf(keys[0]!)).toBe("sold");
  });

  it("sells a blocked seat, refuses a sold one, and warns about a single seat", async () => {
    await call(admin, "POST", `/performances/${performanceId}/seats/block`, { seatKeys: [keys[5]], reason: "Regie" });
    expect((await sell(admin, { seats: [{ seatKey: keys[5], ticketTypeId: adult }] })).status).toBe(201);
    expect(await statusOf(keys[5]!)).toBe("sold");
    expect(await (await sell(admin, { seats: [{ seatKey: keys[5], ticketTypeId: adult }] })).json()).toMatchObject({ code: "seat_taken" });

    // Seat 2 alone leaves seat 1 alone at the end of the row: a warning, then sold anyway.
    const single = { seats: [{ seatKey: keys[1], ticketTypeId: adult }] };
    expect(await (await sell(admin, single)).json()).toMatchObject({ code: "single_seat" });
    expect((await sell(admin, { ...single, allowSingles: true })).status).toBe(201);
  });

  it("sells free places, not more than are left", async () => {
    const eventId = (await (await call(admin, "POST", "/events", { title: { nl: "Gala" } })).json()).id;
    const type = (
      await (
        await call(admin, "POST", `/events/${eventId}/ticket-types`, { name: { nl: "Gast" }, pricing: "fixed", priceCents: 500 })
      ).json()
    ).id;
    const perf = (
      await (await call(admin, "POST", `/events/${eventId}/performances`, { startsAt: `${year}-05-01T20:00:00+02:00`, capacity: 3 })).json()
    ).id;
    expect((await call(admin, "POST", `/events/${eventId}/status`, { status: "published" })).status).toBe(200);

    const places = (quantity: number) =>
      call(admin, "POST", "/box-office/orders", {
        performanceId: perf,
        locale: "nl",
        payment: "cash",
        buyer,
        places: [{ ticketTypeId: type, quantity }],
      });
    expect(await (await places(2)).json()).toMatchObject({ status: "confirmed", totalCents: 1000 });
    expect(await (await places(2)).json()).toMatchObject({ code: "places_not_available", errors: [{ message: "1" }] });
    expect((await places(1)).status).toBe(201);
  });

  it("refuses nothing chosen and a ticket type of another event", async () => {
    expect(await (await sell(admin, {})).json()).toMatchObject({ code: "no_seats_chosen" });
    const other = await publishedRowEvent(admin);
    expect(await (await sell(admin, { seats: [{ seatKey: keys[0], ticketTypeId: other.typeIds[0] }] })).json()).toMatchObject({
      code: "ticket_type_not_available",
    });
  });

  it("is for orders.create: the box office yes, the board no", async () => {
    expect((await sell(await signInAs("box_office"), { seats: [{ seatKey: keys[0], ticketTypeId: adult }] })).status).toBe(201);
    expect((await sell(await signInAs("board"), { seats: [{ seatKey: keys[1], ticketTypeId: adult }] })).status).toBe(403);
  });
});
