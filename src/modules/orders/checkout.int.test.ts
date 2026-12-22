import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { order, orderLine, performanceSeat, seat, ticket, ticketType } from "@/db/schema";
import { emptyLayout } from "@/seating/layout";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { checkout, expireCarts, findOrder, getCart, holdSeats, releaseSeats, type CheckoutInput } from "./index";

// Checking out: the basket becomes an order (design doc 05 §3, step 5–6).

const api = createApi();
const ORIGIN = "http://localhost:3000";
let admin: string;
const year = new Date().getFullYear() + 1;
const at = (day: number) => `${year}-03-${String(day).padStart(2, "0")}T20:00:00+01:00`;

function call(method: string, path: string, body?: object) {
  return api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN, cookie: admin, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;

/** A row of six seats side by side. */
async function rowPlan(venueId: string): Promise<string> {
  const plan = await json<{ id: string; revision: number }>(call("POST", `/venues/${venueId}/seating-plans`, { name: "Rij" }));
  const layout = emptyLayout();
  layout.sections = [
    {
      key: "s",
      label: {},
      groups: [
        {
          kind: "row",
          key: "r",
          label: "A",
          seats: Array.from({ length: 6 }, (_, i) => ({ key: `a${i + 1}`, label: String(i + 1), x: 200 + i * 52, y: 600 })),
        },
      ],
    },
  ] as typeof layout.sections;
  expect((await call("PUT", `/seating-plans/${plan.id}/layout`, { revision: plan.revision, layout })).status).toBe(200);
  return plan.id;
}

type TicketTypeBody = {
  name: object;
  pricing: "fixed" | "free";
  priceCents?: number;
  visibility?: string;
  maxPerOrder?: number;
  minPerOrder?: number;
};

/** A published event on a row of six seats, with the given ticket types (default: Volwassene € 12,50). */
async function publishedEvent(types: TicketTypeBody[] = [{ name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 }]) {
  const venueId = (await json<{ id: string }>(call("POST", "/venues", { name: `Zaal ${Math.random()}` }))).id;
  const planId = await rowPlan(venueId);
  const eventId = (await json<{ id: string }>(call("POST", "/events", { title: { nl: `Peter Pan ${Math.random()}` } }))).id;
  const typeIds: string[] = [];
  for (const body of types) typeIds.push((await json<{ id: string }>(call("POST", `/events/${eventId}/ticket-types`, body))).id);
  const performanceId = (
    await json<{ id: string }>(call("POST", `/events/${eventId}/performances`, { startsAt: at(14), venueId, seatingPlanId: planId }))
  ).id;
  expect((await call("POST", `/events/${eventId}/status`, { status: "published" })).status).toBe(200);
  return { eventId, performanceId, typeIds };
}

const keysOf = async (performanceId: string) =>
  (
    await db()
      .select({ key: seat.seatKey })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(eq(performanceSeat.performanceId, performanceId))
      .orderBy(seat.sortOrder)
  ).map((r) => r.key);
const seatStatuses = async (performanceId: string) =>
  (await db().select({ status: performanceSeat.status }).from(performanceSeat).where(eq(performanceSeat.performanceId, performanceId))).map(
    (r) => r.status,
  );
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return err as DomainError;
  }
  throw new Error("expected a DomainError");
};

const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null };
const input = (token: string, extra: Partial<CheckoutInput> = {}): CheckoutInput => ({ token, buyer, locale: "nl", choices: [], ...extra });

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

describe("checkout", () => {
  it("makes an order that waits for payment, with a number, the buyer and the prices", async () => {
    const { performanceId } = await publishedEvent();
    const [a, b, c] = (await keysOf(performanceId)) as [string, string, string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] }, now);

    const placed = await checkout(input(cart.token!), now);
    expect(placed).toMatchObject({ number: `${now.getFullYear()}-000001`, status: "pending_payment", totalCents: 2500 });
    expect(placed.expiresAt).toEqual(cart.expiresAt);

    const [row] = await db().select().from(order);
    expect(row).toMatchObject({
      status: "pending_payment",
      buyerFirstName: "Jan",
      buyerLastName: "Peeters",
      buyerEmail: "jan@example.com",
      locale: "nl",
      subtotalCents: 2500,
      totalCents: 2500,
    });
    expect(row!.termsAcceptedAt).toEqual(now);
    expect(row!.confirmedAt).toBeNull();
    // The seats stay held, there are no tickets yet, and it is no basket any more.
    expect((await seatStatuses(performanceId)).filter((s) => s === "held")).toHaveLength(2);
    expect(await db().select().from(ticket)).toHaveLength(0);
    expect(await getCart(cart.token!, now)).toBeNull();
    const lines = await db().select().from(orderLine);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.description).toEqual({ nl: expect.stringMatching(/^Peter Pan .* — Volwassene$/) });

    // The next order gets the next number.
    const other = await holdSeats({ token: null, performanceId, seatKeys: [c] }, now);
    expect((await checkout(input(other.token!), now)).number).toBe(`${now.getFullYear()}-000002`);
  });

  it("works the price out again for the ticket type chosen per seat", async () => {
    const { performanceId, typeIds } = await publishedEvent([
      { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 },
      { name: { nl: "Kind" }, pricing: "fixed", priceCents: 800 },
    ]);
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });
    expect(cart.totalCents).toBe(2500);

    const placed = await checkout(input(cart.token!, { choices: [{ performanceId, seatKey: b, ticketTypeId: typeIds[1]! }] }));
    expect(placed.totalCents).toBe(2050);
    const lines = await db().select().from(orderLine);
    expect(lines.map((l) => [l.ticketTypeId, l.unitPriceCents]).sort()).toEqual(
      [
        [typeIds[0], 1250],
        [typeIds[1], 800],
      ].sort(),
    );
  });

  it("refuses when the prices changed since the buyer saw the total, and places it with the new total", async () => {
    const { performanceId, typeIds } = await publishedEvent();
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });
    expect(cart.totalCents).toBe(2500);
    await db().update(ticketType).set({ priceCents: 1500 }).where(eq(ticketType.id, typeIds[0]!));

    const err = await checkout(input(cart.token!, { expectedTotalCents: 2500 })).catch((e: DomainError) => e);
    expect(err).toMatchObject({ code: "price_changed", problems: [{ path: "totalCents", message: "3000" }] });
    expect(await db().select().from(order).where(eq(order.status, "pending_payment"))).toHaveLength(0);

    expect(await checkout(input(cart.token!, { expectedTotalCents: 3000 }))).toMatchObject({ totalCents: 3000 });
  });

  it("confirms a free order at once: tickets made, seats sold", async () => {
    const { performanceId } = await publishedEvent([{ name: { nl: "Gratis" }, pricing: "free" }]);
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });

    const placed = await checkout(input(cart.token!));
    expect(placed).toMatchObject({ status: "confirmed", totalCents: 0 });
    const [row] = await db().select().from(order);
    expect(row!.status).toBe("confirmed");
    expect(row!.confirmedAt).not.toBeNull();
    expect((await seatStatuses(performanceId)).filter((s) => s === "sold")).toHaveLength(2);
    const tickets = await db().select().from(ticket);
    expect(tickets).toHaveLength(2);
    expect(new Set(tickets.map((t) => t.code)).size).toBe(2);
    expect(tickets.every((t) => t.status === "valid" && t.seatId)).toBe(true);
    // A sold seat is nobody's to take, however much time passes.
    expect(await expireCarts(new Date(Date.now() + 60 * 60_000))).toBe(0);
    expect((await seatStatuses(performanceId)).filter((s) => s === "sold")).toHaveLength(2);
  });

  it("refuses a ticket type that is not for sale, or whose limits the order breaks", async () => {
    const { performanceId, typeIds } = await publishedEvent([
      { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250, maxPerOrder: 1 },
      { name: { nl: "Kassa" }, pricing: "free", visibility: "box_office_only" },
    ]);
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });

    expect(
      (await failure(checkout(input(cart.token!, { choices: [{ performanceId, seatKey: a, ticketTypeId: typeIds[1]! }] })))).code,
    ).toBe("ticket_type_not_available");
    const limit = await failure(checkout(input(cart.token!)));
    expect(limit.code).toBe("ticket_type_limit");
    expect(limit.problems).toEqual([{ path: typeIds[0], message: "max:1" }]);
    // Nothing happened: still a basket, still held.
    expect(await getCart(cart.token!)).not.toBeNull();
    expect(await db().select().from(order).where(eq(order.status, "cart"))).toHaveLength(1);
  });

  it("refuses an empty basket, a basket that ran out and choices about other seats", async () => {
    const { performanceId, typeIds } = await publishedEvent();
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a] }, now);

    expect(
      (await failure(checkout(input(cart.token!, { choices: [{ performanceId, seatKey: b, ticketTypeId: typeIds[0]! }] }), now))).code,
    ).toBe("seat_not_found");
    await releaseSeats(cart.token!, performanceId, [a], now);
    expect((await failure(checkout(input(cart.token!), now))).code).toBe("cart_empty");

    const again = await holdSeats({ token: cart.token!, performanceId, seatKeys: [a] }, now);
    const late = new Date(again.expiresAt.getTime() + 1000);
    expect((await failure(checkout(input(cart.token!), late))).code).toBe("cart_not_found");
    expect((await failure(checkout(input("x".repeat(43)), now))).code).toBe("cart_not_found");
  });

  it("lets only one of two simultaneous checkouts of a basket through", async () => {
    const { performanceId } = await publishedEvent();
    const [a] = (await keysOf(performanceId)) as [string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a] });
    const results = await Promise.allSettled([checkout(input(cart.token!)), checkout(input(cart.token!))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db().select().from(order)).toHaveLength(1);
    expect(await db().select().from(orderLine)).toHaveLength(1);
  });

  it("lets an order that was never paid run out like a basket", async () => {
    const { performanceId } = await publishedEvent();
    const [a] = (await keysOf(performanceId)) as [string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a] }, now);
    await checkout(input(cart.token!), now);
    expect(await expireCarts(now)).toBe(0);
    expect(await expireCarts(new Date(cart.expiresAt.getTime() + 1000))).toBe(1);
    expect(await seatStatuses(performanceId)).not.toContain("held");
    const [row] = await db().select().from(order);
    expect(row!.status).toBe("expired");
  });
});

describe("the order page", () => {
  afterAll(async () => {
    await stopRealtime();
    await stopQueue();
  });

  it("shows an order to whoever has the secret, and no basket", async () => {
    const { performanceId } = await publishedEvent();
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });
    expect(await findOrder(cart.token!)).toBeNull();

    await checkout(input(cart.token!));
    const view = (await findOrder(cart.token!))!;
    expect(view).toMatchObject({
      status: "pending_payment",
      buyerName: "Jan Peeters",
      buyerEmail: "jan@example.com",
      totalCents: 2500,
      tickets: [],
    });
    expect(view.number).toMatch(/^\d{4}-000001$/);
    expect(view.lines).toHaveLength(2);
    expect(view.lines[0]).toMatchObject({ seat: { groupKind: "row", groupLabel: "A" }, quantity: 1, totalCents: 1250 });
    expect(await findOrder("x".repeat(43))).toBeNull();
  });

  it("lists the tickets of a confirmed order", async () => {
    const { performanceId } = await publishedEvent([{ name: { nl: "Gratis" }, pricing: "free" }]);
    const [a, b] = (await keysOf(performanceId)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });
    await checkout(input(cart.token!));
    const view = (await findOrder(cart.token!))!;
    expect(view.status).toBe("confirmed");
    expect(view.tickets).toHaveLength(2);
    expect(view.tickets.every((t) => t.valid && t.code.length >= 16 && t.seat)).toBe(true);
  });

  async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, until: RegExp): Promise<string> {
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 3000;
    while (!until.test(text)) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no ${until} in: ${text}`)), deadline - Date.now())),
      ]);
      if (chunk.done) throw new Error(`stream ended: ${text}`);
      text += decoder.decode(chunk.value);
    }
    return text;
  }

  it("lets the buyer follow the order by its secret and tells them when it ran out", async () => {
    const { performanceId } = await publishedEvent();
    const [a] = (await keysOf(performanceId)) as [string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a] }, now);
    const stream = (token: string) => api.request(`${ORIGIN}/api/v1/realtime/stream?room=order:${token}`);

    // A basket is no order yet, and a made-up secret is nothing: both are "no such room".
    expect((await stream(cart.token!)).status).toBe(404);
    await checkout(input(cart.token!), now);
    expect((await stream("x".repeat(43))).status).toBe(404);

    const res = await stream(cart.token!);
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await readUntil(reader, /event: ready/);
    await expireCarts(new Date(cart.expiresAt.getTime() + 1000));
    const text = await readUntil(reader, /data: /);
    expect(text).toContain('data: {"status":"expired"}');
    // The secret itself is never in what is sent.
    expect(text).not.toContain(cart.token!);
    await reader.cancel();
  });
});
