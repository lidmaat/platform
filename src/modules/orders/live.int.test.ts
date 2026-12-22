import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "@/api/app";
import { type LiveSeatsMessage } from "@/core/live-seats";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { db } from "@/db";
import { performanceSeat, seat } from "@/db/schema";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { stopRealtime, subscribe } from "@/modules/realtime/hub";
import { expireCarts, holdSeats, releaseSeats } from "./index";

// Buyers following a performance see every change to its seats, and nothing that was rolled back.

const api = createApi();
const ORIGIN = "http://localhost:3000";
let admin: string;
const year = new Date().getFullYear() + 1;

function staff(method: string, path: string, body?: object) {
  return api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN, cookie: admin, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;

let performanceId: string;
let eventSlug: string;
let performanceSlug: string;
let keys: string[];
let messages: LiveSeatsMessage[];
let stop: () => void;

afterAll(stopRealtime);

beforeEach(async () => {
  stop?.();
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
  performanceId = p.id;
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
  messages = [];
  stop = await subscribe(performanceRoom(performanceId), {
    message: (data) => messages.push(JSON.parse(data) as LiveSeatsMessage),
    resync: () => {},
  });
});

describe("live seat updates", () => {
  it("announces held, released and expired seats with how the performance stands", async () => {
    const start = new Date();
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!, keys[1]!] }, start);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0]).toEqual({ changes: { [keys[0]!]: "held", [keys[1]!]: "held" }, availability: "available", freePlaces: null });

    await releaseSeats(cart.token!, performanceId, [keys[0]!], start);
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    expect(messages[1]!.changes).toEqual({ [keys[0]!]: "available" });

    await expireCarts(new Date(start.getTime() + 11 * 60_000));
    await vi.waitFor(() => expect(messages).toHaveLength(3));
    expect(messages[2]!.changes).toEqual({ [keys[1]!]: "available" });
  });

  it("says when everything left is in a basket, instead of sold out", async () => {
    // All but one seat sold, the last one held by a buyer.
    const rest = keys.slice(1);
    await db().execute(
      sql`update performance_seat set status = 'blocked' where performance_id = ${performanceId} and seat_id in (select id from seat where seat_key <> ${keys[0]!} and seating_plan_version_id = (select seating_plan_version_id from performance where id = ${performanceId}))`,
    );
    expect(rest.length).toBeGreaterThan(0);
    await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!] });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0]!.availability).toBe("all_held");
  });

  it("sends nothing for a hold that failed", async () => {
    await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!] });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    await expect(holdSeats({ token: null, performanceId, seatKeys: [keys[1]!, keys[0]!] })).rejects.toMatchObject({ code: "seat_taken" });
    // A witness hold after it: its message is the next one, so nothing came in between.
    await holdSeats({ token: null, performanceId, seatKeys: [keys[2]!] });
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    expect(messages[1]!.changes).toEqual({ [keys[2]!]: "held" });
  });

  it("announces seats that staff block and release", async () => {
    await staff("POST", `/performances/${performanceId}/seats/block`, { seatKeys: [keys[3]], reason: "camera" });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    // The reason stays inside.
    expect(JSON.stringify(messages[0])).not.toContain("camera");
    expect(messages[0]!.changes).toEqual({ [keys[3]!]: "blocked" });
    await staff("POST", `/performances/${performanceId}/seats/unblock`, { seatKeys: [keys[3]] });
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    expect(messages[1]!.changes).toEqual({ [keys[3]!]: "available" });
  });
});

describe("the seat state for (re)connecting", () => {
  it("lists seats that are not free, and counts a basket whose time is over as free", async () => {
    const start = new Date(Date.now() - 20 * 60_000);
    await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!] }, start); // over since 10 minutes
    await holdSeats({ token: null, performanceId, seatKeys: [keys[1]!] }); // running
    await staff("POST", `/performances/${performanceId}/seats/block`, { seatKeys: [keys[2]], reason: "pers" });

    const res = await api.request(`${ORIGIN}/api/v1/events/${eventSlug}/performances/${performanceSlug}/seat-state`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      unavailable: { [keys[1]!]: "held", [keys[2]!]: "blocked" },
      availability: "available",
      freePlaces: null,
    });

    const unknown = await api.request(`${ORIGIN}/api/v1/events/${eventSlug}/performances/2000-01-01-2000/seat-state`);
    expect(unknown.status).toBe(404);
  });
});
