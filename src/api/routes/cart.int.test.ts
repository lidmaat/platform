import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { order, performance, performanceSeat, seat } from "@/db/schema";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { resetDatabase, seedOrg, signInAs, apiCall, json, cookieOf } from "@test/helpers";

// The buyer's basket over HTTP: the cookie, the answers, and what is refused.

const api = createApi();
const ORIGIN = "http://localhost:3000";
let admin: string;
const year = new Date().getFullYear() + 1;

const staff = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });
/** A buyer: no session, only the basket cookie they were given. */
function buyer(method: string, path: string, options: { cookie?: string; body?: object; origin?: string } = {}) {
  return api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

let eventSlug: string;
let performanceSlug: string;
let keys: string[];

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  const venueId = (await json<{ id: string }>(staff("POST", "/venues", { name: "Feestzaal" }))).id;
  const planId = (await json<{ id: string }>(staff("POST", `/venues/${venueId}/seating-plans/import`, { format: "grid-v1", data: tsjb })))
    .id;
  const created = await json<{ id: string; slug: string }>(staff("POST", "/events", { title: { nl: "Peter Pan" } }));
  await staff("POST", `/events/${created.id}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
  const p = await json<{ id: string; slug: string }>(
    staff("POST", `/events/${created.id}/performances`, { startsAt: `${year}-03-14T20:00:00+01:00`, venueId, seatingPlanId: planId }),
  );
  await staff("POST", `/events/${created.id}/status`, { status: "published" });
  eventSlug = created.slug;
  performanceSlug = p.slug;
  keys = (
    await db()
      .select({ key: seat.seatKey })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(eq(performanceSeat.performanceId, p.id))
      .orderBy(seat.sortOrder)
  ).map((r) => r.key);
});

const hold = (seatKeys: string[], cookie?: string) =>
  buyer("POST", "/cart/seats", { cookie, origin: ORIGIN, body: { eventSlug, performanceSlug, seatKeys } });

describe("the basket", () => {
  it("lets the cookie live as long as a basket that started again", async () => {
    const first = await hold([keys[0]!]);
    const cookie = cookieOf(first)!;
    await buyer("POST", "/cart/seats/release", { cookie, origin: ORIGIN, body: { eventSlug, performanceSlug, seatKeys: [keys[0]!] } });
    await db()
      .update(order)
      .set({ expiresAt: new Date(Date.now() + 60_000) });
    const next = await hold([keys[1]!], cookie);
    const { expiresAt } = await json<{ expiresAt: string }>(next);
    const until = /Expires=([^;]+)/i.exec(next.headers.get("set-cookie") ?? "")?.[1];
    expect(Math.abs(Date.parse(until ?? "") - Date.parse(expiresAt))).toBeLessThan(1000);
  });

  it("starts with the first seat, keeps its secret in an httpOnly cookie and answers without it", async () => {
    expect(await json(buyer("GET", "/cart"))).toEqual({ cart: null });

    const res = await hold([keys[0]!]);
    expect(res.status).toBe(200);
    const header = res.headers.get("set-cookie")!;
    expect(header).toMatch(/lidmaat\.cart=[A-Za-z0-9_-]{43}/);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
    const body = await json<{ seats: { seatKey: string; unitPriceCents: number; eventSlug: string }[]; totalCents: number }>(res);
    expect(body).toMatchObject({ totalCents: 1250, seats: [{ seatKey: keys[0], unitPriceCents: 1250, eventSlug }] });
    expect(JSON.stringify(body)).not.toMatch(/[A-Za-z0-9_-]{43}/);

    const cookie = cookieOf(res)!;
    const again = await hold([keys[1]!], cookie);
    // The same secret, for as long as the basket now has.
    expect(cookieOf(again)).toBe(cookie);
    expect((await json<{ totalCents: number }>(again)).totalCents).toBe(2500);
    expect((await json<{ cart: { seats: unknown[] } }>(buyer("GET", "/cart", { cookie }))).cart.seats).toHaveLength(2);
  });

  it("gives seats back and refuses what is taken, with the seat in the answer", async () => {
    const mine = cookieOf(await hold([keys[0]!, keys[1]!]))!;
    const taken = await hold([keys[1]!, keys[2]!]);
    expect(taken.status).toBe(409);
    expect(await json(taken)).toMatchObject({ code: "seat_taken", errors: [{ path: keys[1], message: "taken" }] });

    const released = await buyer("POST", "/cart/seats/release", {
      cookie: mine,
      origin: ORIGIN,
      body: { eventSlug, performanceSlug, seatKeys: [keys[0]] },
    });
    expect((await json<{ seats: unknown[] }>(released)).seats).toHaveLength(1);
    // Free for the other buyer now.
    expect((await hold([keys[0]!])).status).toBe(200);
  });

  it("is emptied at once: its seats are free, its cookie is gone", async () => {
    const mine = cookieOf(await hold([keys[0]!, keys[1]!]))!;
    const gone = await buyer("DELETE", "/cart", { cookie: mine, origin: ORIGIN });
    expect(gone.status).toBe(204);
    expect(gone.headers.get("set-cookie")).toMatch(/lidmaat\.cart=;.*Max-Age=0/i);
    expect(await json(buyer("GET", "/cart", { cookie: mine }))).toEqual({ cart: null });
    expect((await hold([keys[0]!, keys[1]!])).status).toBe(200);
    // Again, or without a basket: nothing to do. From another site: refused.
    expect((await buyer("DELETE", "/cart", { cookie: mine, origin: ORIGIN })).status).toBe(204);
    expect((await buyer("DELETE", "/cart")).status).toBe(204);
    expect((await buyer("DELETE", "/cart", { cookie: mine, origin: "https://evil.example" })).status).toBe(403);
  });

  it("is not emptied any more once it is an order", async () => {
    const mine = cookieOf(await hold([keys[0]!]))!;
    await db()
      .update(order)
      .set({ status: "pending_payment", number: "2026-000001", buyerEmail: "an@example.be", buyerFirstName: "An", buyerLastName: "Claes" });
    expect((await buyer("DELETE", "/cart", { cookie: mine, origin: ORIGIN })).status).toBe(204);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "pending_payment" });
    expect((await hold([keys[0]!])).status).toBe(409);
  });

  it("refuses unknown performances, forged cookies and bad input", async () => {
    const none = await buyer("POST", "/cart/seats", {
      origin: ORIGIN,
      body: { eventSlug, performanceSlug: "2000-01-01-2000", seatKeys: [keys[0]] },
    });
    expect(none.status).toBe(404);
    expect(await json(none)).toMatchObject({ code: "performance_not_found" });

    // A cookie that is not a basket: ignored, the seat starts a new one.
    expect((await hold([keys[0]!], `lidmaat.cart=${"x".repeat(43)}`)).status).toBe(200);
    const bad = await buyer("POST", "/cart/seats", { origin: ORIGIN, body: { eventSlug, performanceSlug, seatKeys: [] } });
    expect(bad.status).toBe(400);
    const release = await buyer("POST", "/cart/seats/release", {
      origin: ORIGIN,
      body: { eventSlug, performanceSlug, seatKeys: [keys[0]] },
    });
    expect(await json(release)).toMatchObject({ code: "cart_not_found" });
  });

  it("does not take orders from another site once a basket cookie is there", async () => {
    const cookie = cookieOf(await hold([keys[0]!]))!;
    const foreign = await buyer("POST", "/cart/seats", {
      cookie,
      origin: "https://evil.example",
      body: { eventSlug, performanceSlug, seatKeys: [keys[1]] },
    });
    expect(foreign.status).toBe(403);
    expect(await json(foreign)).toMatchObject({ code: "origin_not_allowed" });
    const noOrigin = await buyer("POST", "/cart/seats", { cookie, body: { eventSlug, performanceSlug, seatKeys: [keys[1]] } });
    expect(noOrigin.status).toBe(403);
  });

  it("does not hold seats of an event that is not published", async () => {
    await db().update(performance).set({ status: "cancelled" });
    const res = await hold([keys[0]!]);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: "performance_not_on_sale" });
  });
});
