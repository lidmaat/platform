import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { order, performanceSeat, seat } from "@/db/schema";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";

// Placing the order over HTTP: the basket cookie in, the order's secret out.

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
function buyer(method: string, path: string, options: { cookie?: string; body?: object } = {}) {
  return api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}
const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const cookieOf = (res: Response) => /lidmaat\.cart=[^;]+/.exec(res.headers.get("set-cookie") ?? "")?.[0];

let eventSlug: string;
let performanceSlug: string;
let typeId: string;
let keys: string[];
const details = { firstName: "Jan", lastName: "Peeters", email: " Jan@Example.com ", phone: "0470 12 34 56" };
const body = (extra: object = {}) => ({ buyer: details, locale: "nl", termsAccepted: true, choices: [], ...extra });

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  const venueId = (await json<{ id: string }>(staff("POST", "/venues", { name: "Feestzaal" }))).id;
  const planId = (await json<{ id: string }>(staff("POST", `/venues/${venueId}/seating-plans/import`, { format: "grid-v1", data: tsjb })))
    .id;
  const created = await json<{ id: string; slug: string }>(staff("POST", "/events", { title: { nl: "Peter Pan" } }));
  typeId = (
    await json<{ id: string }>(
      staff("POST", `/events/${created.id}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 }),
    )
  ).id;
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
  buyer("POST", "/cart/seats", { cookie, body: { eventSlug, performanceSlug, seatKeys } });

describe("POST /checkout", () => {
  it("places the order, gives the secret back and ends the basket cookie", async () => {
    const cookie = cookieOf(await hold([keys[0]!, keys[1]!]))!;
    const res = await buyer("POST", "/checkout", {
      cookie,
      body: body({ choices: [{ eventSlug, performanceSlug, seatKey: keys[0], ticketTypeId: typeId }] }),
    });
    expect(res.status).toBe(200);
    const placed = await json<{ token: string; number: string; status: string; totalCents: number }>(res);
    expect(placed).toMatchObject({ status: "pending_payment", totalCents: 2500, number: expect.stringMatching(/^\d{4}-000001$/) });
    expect(placed.token).toBe(cookie.split("=")[1]);
    expect(res.headers.get("set-cookie")).toMatch(/lidmaat\.cart=;|Max-Age=0|expires=Thu, 01 Jan 1970/i);
    const [row] = await db().select().from(order);
    expect(row).toMatchObject({ buyerEmail: "jan@example.com", buyerPhone: "0470 12 34 56", locale: "nl" });
    // The basket is gone: the same cookie finds nothing.
    expect(await json(buyer("GET", "/cart", { cookie }))).toEqual({ cart: null });
  });

  it("refuses without a basket, without agreeing, and with bad details", async () => {
    const none = await buyer("POST", "/checkout", { body: body() });
    expect(none.status).toBe(404);
    expect(await json(none)).toMatchObject({ code: "cart_not_found" });

    const cookie = cookieOf(await hold([keys[0]!]))!;
    for (const bad of [
      body({ termsAccepted: false }),
      body({ buyer: { ...details, email: "nope" } }),
      body({ buyer: { ...details, firstName: "" } }),
      body({ locale: "xx" }),
    ]) {
      const res = await buyer("POST", "/checkout", { cookie, body: bad });
      expect(res.status).toBe(400);
      expect(await json(res)).toMatchObject({ code: "invalid_request" });
    }
    // None of that spent the basket.
    expect((await json<{ cart: unknown }>(buyer("GET", "/cart", { cookie }))).cart).not.toBeNull();

    const unknown = await buyer("POST", "/checkout", {
      cookie,
      body: body({ choices: [{ eventSlug, performanceSlug: "2000-01-01-2000", seatKey: keys[0], ticketTypeId: typeId }] }),
    });
    expect(unknown.status).toBe(404);
  });
});
