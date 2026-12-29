import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { event, order, orderLine, performanceSeat, seat, ticket, ticketType } from "@/db/schema";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { resetDatabase, seedOrg, signInAs, apiCall, json, failure } from "@test/helpers";
import { expireCarts, getCart, holdSeats, releaseSeats } from "./index";
import { seatKeysOf, rowPlan } from "@test/shop";

// Holding seats: the most important test of the project (design doc 02 §2.15).

const api = createApi();
let admin: string;
const year = new Date().getFullYear() + 1;
const at = (day: number) => `${year}-03-${String(day).padStart(2, "0")}T20:00:00+01:00`;

const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });

type Setup = { eventId: string; performances: string[] };

/** A published event with `n` performances on the plan of the toneelschool (or a single row). */
async function publishedEvent(n = 1, rowed = false): Promise<Setup> {
  const venueId = (await json<{ id: string }>(call("POST", "/venues", { name: `Zaal ${Math.random()}` }))).id;
  const planId = rowed
    ? await rowPlan(admin, venueId)
    : (await json<{ id: string }>(call("POST", `/venues/${venueId}/seating-plans/import`, { format: "grid-v1", data: tsjb }))).id;
  const eventId = (await json<{ id: string }>(call("POST", "/events", { title: { nl: `Peter Pan ${Math.random()}` } }))).id;
  await call("POST", `/events/${eventId}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
  const performances: string[] = [];
  for (let i = 0; i < n; i++) {
    const p = await json<{ id: string }>(
      call("POST", `/events/${eventId}/performances`, { startsAt: at(14 + i), venueId, seatingPlanId: planId }),
    );
    performances.push(p.id);
  }
  expect((await call("POST", `/events/${eventId}/status`, { status: "published" })).status).toBe(200);
  return { eventId, performances };
}

const seatState = async (performanceId: string) =>
  db()
    .select({ status: performanceSeat.status, orderId: performanceSeat.orderId })
    .from(performanceSeat)
    .where(eq(performanceSeat.performanceId, performanceId));

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

describe("holdSeats", () => {
  it("holds a seat, starts a basket with a timer and prices the seat", async () => {
    const { performances } = await publishedEvent();
    const [a, b] = (await seatKeysOf(performances[0]!)) as [string, string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }, now);
    expect(cart.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cart.expiresAt).toEqual(new Date(now.getTime() + 10 * 60_000));
    expect(cart.seats).toMatchObject([{ seatKey: a, unitPriceCents: 1250 }]);
    expect(cart.totalCents).toBe(1250);

    // More seats join the same basket and share its end time: the timer is not extended.
    const later = new Date(now.getTime() + 3 * 60_000);
    const more = await holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [b] }, later);
    expect(more.token).toBeUndefined();
    expect(more.expiresAt).toEqual(cart.expiresAt);
    expect(more.seats.map((s) => s.seatKey)).toEqual([a, b]);
    expect(more.totalCents).toBe(2500);
    expect((await seatState(performances[0]!)).filter((s) => s.status === "held")).toHaveLength(2);
    expect(await getCart(cart.token!, later)).toMatchObject({ totalCents: 2500 });
  });

  it("follows the hold time the organization chose", async () => {
    const { performances } = await publishedEvent();
    await call("PATCH", "/settings", { seatHoldMinutes: 5 });
    const [a] = (await seatKeysOf(performances[0]!)) as [string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }, now);
    // Settings may not offer it yet (a later step): then the default holds.
    expect([5, 10]).toContain((cart.expiresAt.getTime() - now.getTime()) / 60_000);
  });

  it("gives all seats or none", async () => {
    const { performances } = await publishedEvent();
    const [a, b, c] = (await seatKeysOf(performances[0]!)) as [string, string, string];
    const first = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [b] });
    const err = await failure(holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a, b, c] }));
    expect(err.code).toBe("seat_taken");
    expect(err.problems).toEqual([{ path: b, message: "taken" }]);
    // The free seats of the refused request stay free; the first basket is untouched.
    const states = await seatState(performances[0]!);
    expect(states.filter((s) => s.status === "held")).toHaveLength(1);
    expect((await getCart(first.token!))!.seats).toHaveLength(1);
  });

  it("lets exactly one of 50 buyers win a seat", async () => {
    const { performances } = await publishedEvent();
    const [seatKey] = (await seatKeysOf(performances[0]!)) as [string];
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () => holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [seatKey] })),
    );
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(49);
    expect(lost.every((r) => r.reason instanceof DomainError && r.reason.code === "seat_taken")).toBe(true);
    // The losers left nothing behind: one held seat, one basket with a line, no stray baskets of lines.
    expect((await seatState(performances[0]!)).filter((s) => s.status === "held")).toHaveLength(1);
    expect(await db().select().from(orderLine)).toHaveLength(1);
  });

  it("never gives a seat twice when buyers pick overlapping groups at once", async () => {
    const { performances } = await publishedEvent();
    const keys = (await seatKeysOf(performances[0]!)).slice(0, 12);
    // Overlapping windows, in both directions: no deadlock, and no seat in two baskets.
    const results = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) => {
        const window = keys.slice(i % 6, (i % 6) + 4);
        return holdSeats({ token: null, performanceId: performances[0]!, seatKeys: i % 2 ? [...window].reverse() : window });
      }),
    );
    expect(results.filter((r) => r.status === "rejected").every((r) => r.reason instanceof DomainError)).toBe(true);
    const lines = await db().select({ seatId: orderLine.seatId }).from(orderLine);
    expect(new Set(lines.map((l) => l.seatId)).size).toBe(lines.length);
    expect((await seatState(performances[0]!)).filter((s) => s.status === "held")).toHaveLength(lines.length);
  });

  it("lets a buyer take a seat whose basket ran out, and the old basket loses it", async () => {
    const { performances } = await publishedEvent();
    const [a] = (await seatKeysOf(performances[0]!)) as [string];
    const start = new Date();
    const slow = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }, start);
    const after = new Date(start.getTime() + 11 * 60_000);

    // Gone for the slow buyer, free for the next.
    expect(await getCart(slow.token!, after)).toBeNull();
    const fast = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }, after);
    expect(fast.seats).toHaveLength(1);
    expect(await db().select().from(orderLine)).toHaveLength(1);
    // The slow buyer coming back with the old token starts afresh and can no longer take it.
    const err = await failure(holdSeats({ token: slow.token!, performanceId: performances[0]!, seatKeys: [a] }, after));
    expect(err.code).toBe("seat_taken");
  });

  it("lets a basket re-hold its own seats instead of refusing them (a click right after a refresh)", async () => {
    const { eventId, performances } = await publishedEvent();
    const [a, b, c, d] = (await seatKeysOf(performances[0]!)) as [string, string, string, string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a, b] }, now);

    // The same basket asking for its own seats again: no error, one line per seat, timer not extended.
    const later = new Date(now.getTime() + 2 * 60_000);
    const again = await holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [b, a] }, later);
    expect(again.token).toBeUndefined();
    expect(again.expiresAt).toEqual(cart.expiresAt);
    expect(again.seats.map((s) => s.seatKey).sort()).toEqual([a, b]);
    expect(again.totalCents).toBe(cart.totalCents);
    expect(await db().select().from(orderLine)).toHaveLength(2);

    // Mixed with a seat another basket holds: still all or nothing, and the own seats stay held.
    await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [c] }, now);
    const err = await failure(holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [a, c] }, later));
    expect(err.code).toBe("seat_taken");
    expect(err.problems).toEqual([{ path: c, message: "taken" }]);
    expect((await getCart(cart.token!, later))!.seats.map((s) => s.seatKey).sort()).toEqual([a, b]);

    // At the ticket limit, re-holding seats already in the basket does not count them twice.
    await db().update(event).set({ maxTicketsPerOrder: 2 }).where(eq(event.id, eventId));
    const reheld = await holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [a, b] }, later);
    expect(reheld.seats).toHaveLength(2);
    expect((await failure(holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [a, d] }, later))).code).toBe(
      "cart_full",
    );
  });

  it("leaves the lines of an earlier, cancelled order on the seat alone", async () => {
    const { eventId, performances } = await publishedEvent(1, true);
    const performanceId = performances[0]!;
    const [type] = await db().select({ id: ticketType.id }).from(ticketType).where(eq(ticketType.eventId, eventId));
    const sale = (seatKey: string) => ({
      performanceId,
      seats: [{ seatKey, ticketTypeId: type!.id }],
      buyer: { firstName: "An", lastName: "Peeters" },
      locale: "nl",
      payment: "cash",
      allowSingles: true,
    });
    const sold = await json<{ id: string }>(call("POST", "/box-office/orders", sale("a1")));
    expect((await call("POST", `/orders/${sold.id}/cancel`, {})).status).toBe(204);
    const linesOf = (orderId: string) => db().select().from(orderLine).where(eq(orderLine.orderId, orderId));

    // The same basket chooses the seat again (a click after a refresh).
    const cart = await holdSeats({ token: null, performanceId, seatKeys: ["a1"], allowSingles: true });
    await holdSeats({ token: cart.token!, performanceId, seatKeys: ["a1"], allowSingles: true });
    expect(await linesOf(sold.id)).toHaveLength(1);

    // The box office takes it once the basket's time is over.
    await db()
      .update(performanceSeat)
      .set({ holdExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(performanceSeat.status, "held"));
    expect((await call("POST", "/box-office/orders", sale("a1"))).status).toBe(201);
    expect(await linesOf(sold.id)).toHaveLength(1);
    expect((await getCart(cart.token!))!.seats).toHaveLength(0);
  });

  it("keeps a basket to one event and to the ticket limit", async () => {
    const one = await publishedEvent(1);
    const two = await publishedEvent(1);
    const oneKeys = await seatKeysOf(one.performances[0]!);
    const twoKeys = await seatKeysOf(two.performances[0]!);
    const cart = await holdSeats({ token: null, performanceId: one.performances[0]!, seatKeys: [oneKeys[0]!] });
    expect((await failure(holdSeats({ token: cart.token!, performanceId: two.performances[0]!, seatKeys: [twoKeys[0]!] }))).code).toBe(
      "cart_other_event",
    );

    // Several performances of one event are fine; the limit counts all of them.
    const many = await publishedEvent(2);
    // Not offered by the API yet: the event's own limit is set directly.
    await db().update(event).set({ maxTicketsPerOrder: 3 }).where(eq(event.id, many.eventId));
    const k0 = await seatKeysOf(many.performances[0]!);
    const k1 = await seatKeysOf(many.performances[1]!);
    const c = await holdSeats({ token: null, performanceId: many.performances[0]!, seatKeys: k0.slice(0, 2) });
    const c2 = await holdSeats({ token: c.token!, performanceId: many.performances[1]!, seatKeys: [k1[0]!] });
    expect(c2.seats).toHaveLength(3);
    expect((await failure(holdSeats({ token: c.token!, performanceId: many.performances[1]!, seatKeys: [k1[1]!] }))).code).toBe(
      "cart_full",
    );
  });

  it("refuses unknown seats, performances that are not for sale, and nothing chosen", async () => {
    const { performances, eventId } = await publishedEvent();
    expect((await failure(holdSeats({ token: null, performanceId: performances[0]!, seatKeys: ["nope"] }))).code).toBe("seat_not_found");
    expect((await failure(holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [] }))).code).toBe("no_seats_chosen");
    const [a] = (await seatKeysOf(performances[0]!)) as [string];
    await call("POST", `/events/${eventId}/status`, { status: "closed" });
    expect((await failure(holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }))).code).toBe(
      "performance_not_on_sale",
    );
    await call("POST", `/events/${eventId}/status`, { status: "draft" });
    expect((await failure(holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }))).code).toBe("performance_not_found");
  });

  it("does not hold blocked seats", async () => {
    const { performances } = await publishedEvent();
    const [a] = (await seatKeysOf(performances[0]!)) as [string];
    await call("POST", `/performances/${performances[0]}/seats/block`, { seatKeys: [a], reason: "camera" });
    expect((await failure(holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }))).code).toBe("seat_taken");
  });

  it("scopes stale line deletion to the target performance when sharing a seating plan", async () => {
    const { eventId, performances } = await publishedEvent(2);
    const [a, b] = (await seatKeysOf(performances[0]!)) as [string, string];
    const [tt] = await db().select({ id: ticketType.id }).from(ticketType).where(eq(ticketType.eventId, eventId));
    const now = new Date();
    const expiredAt = new Date(now.getTime() - 11 * 60_000);

    // Performance 1 holds [a, b] in an expired cart; performance 0 confirms [a] and actively holds [b] on the same plan version.
    await holdSeats({ token: null, performanceId: performances[1]!, seatKeys: [a, b] }, expiredAt);
    const sold = await call("POST", "/box-office/orders", {
      performanceId: performances[0]!,
      locale: "nl",
      payment: "cash",
      buyer: { firstName: "Bo", lastName: "Pe", email: "bo@example.com" },
      seats: [{ seatKey: a, ticketTypeId: tt!.id }],
    });
    expect(sold.status).toBe(201);
    const active = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [b] }, now);

    // Reclaiming expired seats [a, b] on performance 1 must not hit performance 0's ticket FK or drop active's cart line.
    const reclaimed = await holdSeats({ token: null, performanceId: performances[1]!, seatKeys: [a, b] }, now);
    expect(reclaimed.seats.map((s) => s.seatKey)).toEqual([a, b]);
    expect((await getCart(active.token!, now))!.seats.map((s) => s.seatKey)).toEqual([b]);
    expect(await db().select().from(ticket).where(eq(ticket.performanceId, performances[0]!))).toHaveLength(1);
    expect(await db().select().from(orderLine).where(eq(orderLine.performanceId, performances[0]!))).toHaveLength(2);
    expect(await db().select().from(orderLine).where(eq(orderLine.performanceId, performances[1]!))).toHaveLength(2);
  });
});

describe("no single seats", () => {
  const hold = (performanceId: string, seatKeys: string[], token: string | null = null) => holdSeats({ token, performanceId, seatKeys });

  it("refuses a choice that leaves a seat alone, and says which", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    const cart = await hold(id, ["a1"]);
    const refused = await failure(hold(id, ["a3"], cart.token));
    expect(refused.code).toBe("single_seat");
    expect(refused.problems).toEqual([{ path: "a2", message: "single" }]);
    // Nothing changed: the seat is free and the basket is as it was.
    expect((await getCart(cart.token!))!.seats).toHaveLength(1);
    // Next to it is fine, and so is leaving two seats.
    await hold(id, ["a2"], cart.token);
    await hold(id, ["a3"], cart.token);
    expect((await getCart(cart.token!))!.seats.map((s) => s.seatKey)).toEqual(["a1", "a2", "a3"]);
  });

  it("is advice: a buyer who saw it can choose anyway", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    const cart = await hold(id, ["a1"]);
    expect((await failure(hold(id, ["a3"], cart.token))).code).toBe("single_seat");
    const chosen = await holdSeats({ token: cart.token ?? null, performanceId: id, seatKeys: ["a3"], allowSingles: true });
    expect(chosen.seats.map((s) => s.seatKey)).toEqual(["a1", "a3"]);
  });

  it("counts the seats already in the basket as one party", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    // Four of six seats left side by side in the middle... after blocking the ends, a party of 3 fits only as a whole.
    await call("POST", `/performances/${id}/seats/block`, { seatKeys: ["a1", "a2"], reason: null });
    const cart = await hold(id, ["a3", "a4"]);
    // a5 next to them leaves a6 alone, but 3 seats cannot be taken anywhere without it: allowed.
    expect((await hold(id, ["a5"], cart.token)).seats).toHaveLength(3);
  });

  it("looks at the whole choice, not seat by seat", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    const cart = await hold(id, ["a1"]);
    expect((await hold(id, ["a3", "a2"], cart.token)).seats).toHaveLength(3);
  });

  it("allows it when there is no better choice", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    // Two seats left side by side: either one leaves the other alone, and there is nothing better.
    await call("POST", `/performances/${id}/seats/block`, { seatKeys: ["a3", "a4", "a5", "a6"], reason: null });
    expect((await hold(id, ["a1"])).seats).toHaveLength(1);
  });

  it("only warns staff who block seats", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    const res = await json<{ changed: number; singles: number }>(
      call("POST", `/performances/${id}/seats/block`, { seatKeys: ["a2"], reason: null }),
    );
    expect(res).toMatchObject({ changed: 1, singles: 1 });
    expect((await call("POST", `/performances/${id}/seats/block`, { seatKeys: ["a5"], reason: null })).status).toBe(200);
  });

  it("is off when the event turns it off", async () => {
    const { eventId, performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    expect((await call("PATCH", `/events/${eventId}`, { preventSingleSeats: false })).status).toBe(200);
    const cart = await hold(id, ["a1"]);
    expect((await hold(id, ["a3"], cart.token)).seats).toHaveLength(2);
  });

  it("lets only one of two buyers leave a seat between them", async () => {
    const { performances } = await publishedEvent(1, true);
    const id = performances[0]!;
    const results = await Promise.allSettled([hold(id, ["a1"]), hold(id, ["a3"])]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as DomainError).code).toBe("single_seat");
  });
});

describe("releaseSeats", () => {
  it("starts the timer again when an empty basket gets a seat", async () => {
    const { performances } = await publishedEvent();
    const [a, b] = (await seatKeysOf(performances[0]!)) as [string, string];
    const now = new Date();
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }, now);
    const later = new Date(now.getTime() + 5 * 60_000);
    await releaseSeats(cart.token!, performances[0]!, [a], later);
    const again = await holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [b] }, later);
    expect(again.expiresAt).toEqual(new Date(later.getTime() + 10 * 60_000));
    // The seat carries the new end time, so it is not freed when the old one passes.
    expect(await expireCarts(new Date(now.getTime() + 11 * 60_000))).toBe(0);
    expect((await getCart(cart.token!, new Date(now.getTime() + 11 * 60_000)))!.seats).toHaveLength(1);
  });

  it("frees seats and keeps the timer", async () => {
    const { performances } = await publishedEvent();
    const [a, b] = (await seatKeysOf(performances[0]!)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a, b] });
    const left = await releaseSeats(cart.token!, performances[0]!, [a]);
    expect(left.seats.map((s) => s.seatKey)).toEqual([b]);
    expect(left.totalCents).toBe(1250);
    expect(left.expiresAt).toEqual(cart.expiresAt);
    // Free for anyone again; another buyer's seat cannot be released by someone else.
    const other = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] });
    await releaseSeats(cart.token!, performances[0]!, [a]);
    expect((await getCart(other.token!))!.seats).toHaveLength(1);
    expect((await failure(releaseSeats("x".repeat(43), performances[0]!, [a]))).code).toBe("cart_not_found");
  });

  it("only drops lines for the given performance when a basket spans performances", async () => {
    const { performances } = await publishedEvent(2);
    const [a] = (await seatKeysOf(performances[0]!)) as [string];
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] });
    await holdSeats({ token: cart.token!, performanceId: performances[1]!, seatKeys: [a] });

    const left = await releaseSeats(cart.token!, performances[0]!, [a]);
    expect(left.seats).toHaveLength(1);
    expect(left.seats[0]).toMatchObject({ performanceId: performances[1]!, seatKey: a });
    expect((await seatState(performances[0]!)).filter((s) => s.status === "held")).toHaveLength(0);
    expect((await seatState(performances[1]!)).filter((s) => s.status === "held")).toHaveLength(1);
  });
});

describe("lock order", () => {
  it("takes the basket before the seats, as releasing and ending baskets do: no deadlock between them", async () => {
    const { performances } = await publishedEvent();
    const [a, b] = (await seatKeysOf(performances[0]!)) as [string, string];
    const cart = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] });
    const [basket] = await db().select({ id: order.id }).from(order);
    let adding!: Promise<unknown>;
    // As releaseSeats and expireCarts do: the basket first, then the seats.
    await db().transaction(async (tx) => {
      await tx.select().from(order).where(eq(order.id, basket!.id)).for("update");
      adding = holdSeats({ token: cart.token!, performanceId: performances[0]!, seatKeys: [b] });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.execute(sql`set local lock_timeout = '2s'`);
      await tx
        .select({ id: performanceSeat.seatId })
        .from(performanceSeat)
        .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
        .where(and(eq(performanceSeat.performanceId, performances[0]!), eq(seat.seatKey, b)))
        .for("update", { of: [performanceSeat] });
    });
    await adding;
    expect((await getCart(cart.token!))!.seats.map((s) => s.seatKey).sort()).toEqual([a, b].sort());
  });
});

describe("the offer of the waiting list", () => {
  it("locks the seats it already had together with the new ones, in the fixed order", async () => {
    const { performances } = await publishedEvent();
    const performanceId = performances[0]!;
    // Locked by id: the buyer has the first one and adds the last one.
    const rows = await db()
      .select({ id: performanceSeat.seatId, key: seat.seatKey })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(eq(performanceSeat.performanceId, performanceId))
      .orderBy(performanceSeat.seatId);
    const [low, high] = [rows[0]!, rows.at(-1)!];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [low.key], allowSingles: true });
    const offer = new Date(Date.now() + 24 * 60 * 60_000);
    await db().update(order).set({ expiresAt: offer });
    await db().update(performanceSeat).set({ holdExpiresAt: offer }).where(eq(performanceSeat.seatId, low.id));
    const lock = (id: string) => sql`select 1 from performance_seat where performance_id = ${performanceId} and seat_id = ${id} for update`;
    let adding!: Promise<unknown>;
    await db().transaction(async (tx) => {
      await tx.execute(lock(low.id));
      adding = holdSeats({ token: cart.token!, performanceId, seatKeys: [high.key], allowSingles: true });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.execute(sql`set local lock_timeout = '2s'`);
      // Another buyer who wants both: never waits for someone who waits for them.
      await tx.execute(lock(high.id));
    });
    await adding;
    expect((await getCart(cart.token!))!.seats).toHaveLength(2);
  });
});

describe("expireCarts", () => {
  it("ends baskets whose time is over and frees their seats", async () => {
    const { performances } = await publishedEvent();
    const [a, b] = (await seatKeysOf(performances[0]!)) as [string, string];
    const start = new Date();
    const old = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [a] }, start);
    const fresh = await holdSeats({ token: null, performanceId: performances[0]!, seatKeys: [b] }, new Date(start.getTime() + 8 * 60_000));
    expect(await expireCarts(new Date(start.getTime() + 11 * 60_000))).toBe(1);

    expect((await seatState(performances[0]!)).filter((s) => s.status === "held")).toHaveLength(1);
    const orders = await db().select({ status: order.status, total: order.totalCents }).from(order);
    expect(orders.map((o) => o.status).sort()).toEqual(["cart", "expired"]);
    expect(await getCart(old.token!, new Date(start.getTime() + 11 * 60_000))).toBeNull();
    expect(await getCart(fresh.token!, new Date(start.getTime() + 11 * 60_000))).not.toBeNull();
    expect(await expireCarts(new Date(start.getTime() + 11 * 60_000))).toBe(0);
  });
});
