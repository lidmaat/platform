import { createApi } from "@/api/app";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, one } from "@/db";
import { ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { placesTaken } from "@/modules/events/places";
import { findPublicEvent } from "@/modules/events";
import { findPublicPerformance } from "@/modules/events/public-performance";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent } from "@test/shop";
import {
  cancelImpact,
  cancelPerformance,
  checkout,
  eventSales,
  expireCarts,
  findOrder,
  getHall,
  listScannablePerformances,
  scanQr,
  searchScanTickets,
  sellAtBoxOffice,
  setPlaces,
} from "./index";
import { listGuests } from "./guests";

// A pass: one ticket for several dates. It takes a place on each of them, and the door decides per pass how often it goes in.

const api = createApi();
let admin: string;
const year = new Date().getFullYear() + 1;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });
const buyer = { firstName: "A", lastName: "B", email: "a@example.com", phone: null };
const allDay = (performanceId: string) => ({ performanceId, entryFrom: null, entryUntil: null });

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

/** Friday, Saturday and Sunday from noon, two places each; a day ticket, and a pass for the three. */
async function festival(pass: object = {}) {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Festival" } }));
  const date = (day: number) =>
    json<{ id: string; slug: string }>(
      call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-0${day}T12:00:00+02:00`, capacity: 2 }),
    );
  const [fri, sat, sun] = [await date(2), await date(3), await date(4)];
  const type = (body: object) =>
    json<{ id: string }>(call("POST", `/events/${ev.id}/ticket-types`, { pricing: "fixed", priceCents: 1000, ...body }));
  const day = await type({ name: { nl: "Dag" } });
  const weekend = await type({
    name: { nl: "Weekendpas" },
    priceCents: 2500,
    passScan: "per_day",
    dates: [fri, sat, sun].map((p) => allDay(p.id)),
    ...pass,
  });
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { ev, fri, sat, sun, day, weekend };
}

const sell = (performanceId: string, ticketTypeId: string, now?: Date) =>
  sellAtBoxOffice(
    { performanceId, seats: [], places: [{ ticketTypeId, quantity: 1 }], buyer, locale: "nl", payment: "cash" },
    SYSTEM_ACTOR,
    now,
  );

describe("a pass as a ticket type", () => {
  it("needs at least two chosen dates without numbered seats", async () => {
    const { ev, fri, sat, weekend, day } = await festival();
    const create = async (body: object) => {
      const res = await call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "X" }, pricing: "free", passScan: "once", ...body });
      return [res.status, (await json<{ code?: string }>(res)).code];
    };
    expect(await create({})).toEqual([400, "pass_dates_invalid"]);
    expect(await create({ dates: [allDay(fri.id)] })).toEqual([400, "pass_dates_invalid"]);
    expect(await create({ dates: [allDay(fri.id), allDay(sat.id)] })).toEqual([201, undefined]);
    expect((await call("PATCH", `/ticket-types/${day.id}`, { passScan: "once" })).status).toBe(400);

    const seated = await publishedRowEvent(admin);
    const extra = await json<{ id: string }>(
      call("POST", `/events/${seated.eventId}/performances`, { startsAt: `${year}-03-20T20:00:00+01:00`, capacity: 5 }),
    );
    const numbered = await call("POST", `/events/${seated.eventId}/ticket-types`, {
      name: { nl: "X" },
      pricing: "free",
      passScan: "once",
      dates: [allDay(extra.id), allDay(seated.performanceId)],
    });
    expect((await json<{ code: string }>(numbered)).code).toBe("pass_dates_invalid");
    expect(weekend).toMatchObject({ passScan: "per_day", passSaleUntil: "first_date", reentry: false });
  });

  it("keeps its dates once ordered; its hours and scan rule may change", async () => {
    const { fri, sat, sun, weekend, day } = await festival();
    await sell(fri.id, weekend.id);
    const patch = async (id: string, body: object) => {
      const res = await call("PATCH", `/ticket-types/${id}`, body);
      return [res.status, (await json<{ code?: string }>(res)).code];
    };
    expect(await patch(weekend.id, { dates: [allDay(fri.id), allDay(sat.id)] })).toEqual([409, "pass_sold"]);
    expect(await patch(weekend.id, { passScan: null })).toEqual([409, "pass_sold"]);
    const hours = [allDay(fri.id), allDay(sat.id), { performanceId: sun.id, entryFrom: "10:00", entryUntil: null }];
    expect(await patch(weekend.id, { dates: hours, passScan: "once", reentry: true })).toEqual([200, undefined]);
    // A day ticket that was sold cannot become a pass either.
    await sell(fri.id, day.id);
    expect(await patch(day.id, { passScan: "once", dates: [allDay(fri.id), allDay(sat.id)] })).toEqual([409, "pass_sold"]);
  });
});

describe("the places of a pass", () => {
  const taken = async (ids: string[], now = new Date()) => {
    const map = await placesTaken(db(), ids, now);
    return ids.map((id) => {
      const n = map.get(id) ?? { held: 0, sold: 0 };
      return n.held + n.sold;
    });
  };

  it("are taken on every date, given back with it, and refused when one date is full", async () => {
    const { ev, fri, sat, sun, day, weekend } = await festival();
    const ids = [fri.id, sat.id, sun.id];
    const cart = await setPlaces({ token: null, performanceId: sat.id, ticketTypeId: weekend.id, quantity: 1 });
    expect(cart.places).toMatchObject([{ quantity: 1, passDates: [{}, {}, {}] }]);
    expect(await taken(ids)).toEqual([1, 1, 1]);
    // From another date's page it is the same line.
    const more = await setPlaces({ token: cart.token!, performanceId: sun.id, ticketTypeId: weekend.id, quantity: 2 });
    expect(more.places).toMatchObject([{ quantity: 2 }]);
    expect(await taken(ids)).toEqual([2, 2, 2]);
    const dayTicket = { token: null, performanceId: fri.id, ticketTypeId: day.id, quantity: 1 };
    expect((await failure(setPlaces(dayTicket))).code).toBe("places_not_available");
    await setPlaces({ token: cart.token!, performanceId: fri.id, ticketTypeId: weekend.id, quantity: 0 });
    expect(await taken(ids)).toEqual([0, 0, 0]);

    // Sunday full: no pass, not even from Friday's page; not at the box office either.
    await sell(sun.id, day.id);
    await sell(sun.id, day.id);
    const again = { token: null, performanceId: fri.id, ticketTypeId: weekend.id, quantity: 1 };
    expect((await failure(setPlaces(again))).code).toBe("places_not_available");
    expect((await failure(sell(fri.id, weekend.id))).code).toBe("places_not_available");
    expect((await findPublicEvent(ev.slug)) as object).toMatchObject({ passes: [{ priceCents: 2500, performanceSlug: null }] });
  });

  it("count a day ticket and a pass in the same basket together, and come free when the basket runs out", async () => {
    const { fri, sat, sun, day, weekend } = await festival();
    const cart = await setPlaces({ token: null, performanceId: sat.id, ticketTypeId: day.id, quantity: 1 });
    const pass = (quantity: number) => setPlaces({ token: cart.token!, performanceId: fri.id, ticketTypeId: weekend.id, quantity });
    expect((await failure(pass(2))).code).toBe("places_not_available");
    await pass(1);
    expect(await taken([fri.id, sat.id, sun.id])).toEqual([1, 2, 1]);
    await expireCarts(new Date(Date.now() + 3 * 3600_000));
    expect(await taken([fri.id, sat.id, sun.id])).toEqual([0, 0, 0]);
  });

  it("are never sold twice to buyers and staff who ask at the same moment", async () => {
    const { fri, sat, sun, day, weekend } = await festival();
    const online = (performanceId: string, ticketTypeId: string) => setPlaces({ token: null, performanceId, ticketTypeId, quantity: 1 });
    const all = await Promise.allSettled([
      ...[fri, sat, sun].map((p) => online(p.id, weekend.id)),
      ...[sun, sat, fri].map((p) => online(p.id, day.id)),
      ...[sun, fri].map((p) => sell(p.id, weekend.id)),
    ]);
    // Refused for want of places only: no deadlock.
    const refused = all.flatMap((r) => (r.status === "rejected" ? [(r.reason as { code?: string }).code] : []));
    expect(new Set(refused)).toEqual(new Set(["places_not_available"]));
    for (const n of await taken([fri.id, sat.id, sun.id])) expect(n).toBeLessThanOrEqual(2);
  });

  it("a date that is over no longer counts", async () => {
    const { fri, sat, day, weekend } = await festival({ passSaleUntil: "last_date" });
    await sell(fri.id, day.id);
    await sell(fri.id, day.id);
    const saturday = new Date(`${year}-07-03T06:00:00Z`);
    expect((await setPlaces({ token: null, performanceId: sat.id, ticketTypeId: weekend.id, quantity: 1 }, saturday)).places).toHaveLength(
      1,
    );
  });

  it("the seats of a date in a pass cannot become numbered", async () => {
    const { fri } = await festival();
    const seated = await publishedRowEvent(admin);
    const other = await json<{ performances: { venueId: string; seatingPlanId: string }[] }>(call("GET", `/events/${seated.eventId}`));
    const { venueId, seatingPlanId } = other.performances[0]!;
    const res = await call("PATCH", `/performances/${fri.id}`, { venueId, seatingPlanId });
    expect([res.status, (await json<{ code: string }>(res)).code]).toEqual([409, "performance_in_pass"]);
  });
});

describe("selling a pass online", () => {
  const friday = new Date(`${year}-07-02T11:00:00Z`);

  it("stops when the first date starts, or runs until the last one", async () => {
    const first = await festival();
    const names = async (ev: { slug: string }, slug: string) => {
      const page = await findPublicPerformance(ev.slug, slug, friday);
      return page && "ticketTypes" in page ? page.ticketTypes.map((t) => t.name.nl) : null;
    };
    const buy = (f: typeof first) => setPlaces({ token: null, performanceId: f.sat.id, ticketTypeId: f.weekend.id, quantity: 1 }, friday);
    expect(await names(first.ev, first.sat.slug)).toEqual(["Dag"]);
    expect((await failure(buy(first))).code).toBe("ticket_type_not_found");
    // The box office decides for itself.
    expect((await sell(first.sat.id, first.weekend.id, friday)).status).toBe("confirmed");

    const last = await festival({ passSaleUntil: "last_date" });
    expect(await names(last.ev, last.sat.slug)).toEqual(["Dag", "Weekendpas"]);
    expect((await buy(last)).places).toHaveLength(1);
  });

  it("is one ticket with all its dates", async () => {
    const { ev, fri, sat, weekend } = await festival();
    const cart = await setPlaces({ token: null, performanceId: sat.id, ticketTypeId: weekend.id, quantity: 1 });
    await checkout({ token: cart.token!, buyer, locale: "nl", choices: [], expectedTotalCents: 2500 });
    const page = (await findPublicPerformance(ev.slug, fri.slug))!;
    expect("ticketTypes" in page && page.ticketTypes[1]!.passDates).toHaveLength(3);
    const order = (await findOrder(cart.token!))!;
    expect(order.lines).toMatchObject([{ quantity: 1, passDates: [{}, {}, {}] }]);

    const paid = await sell(sat.id, weekend.id);
    const view = (await findOrder(paid.token))!;
    expect(view.tickets).toHaveLength(1);
    expect(view.tickets[0]!.passDates!.map((d) => d.startsAt.toISOString().slice(8, 10))).toEqual(["02", "03", "04"]);
    // Once per event, but on the list of every date.
    const sales = await eventSales(ev.id);
    expect([sales.tickets, sales.orders]).toEqual([1, 1]);
    expect([fri, sat].map((p) => sales.performances.get(p.id)!.tickets)).toEqual([1, 1]);
    expect((await listGuests(fri.id))!.guests).toHaveLength(1);
    expect((await getHall(fri.id))!.tickets).toHaveLength(1);
  });
});

describe("cancelling a date of a pass", () => {
  it("leaves the pass valid for the others, and cancels it with the last one", async () => {
    const { fri, sat, sun, day, weekend } = await festival();
    const pass = await sell(fri.id, weekend.id);
    await sell(fri.id, day.id);
    expect(await cancelImpact(fri.id)).toMatchObject({ orders: 1, tickets: 1, paidCents: 1000, passes: 1 });
    expect(await cancelPerformance(fri.id, { refund: false }, SYSTEM_ACTOR)).toMatchObject({ orders: 1, failed: 0 });
    const view = async () => (await findOrder(pass.token))!;
    expect((await view()).status).toBe("confirmed");
    expect((await view()).tickets[0]!.passDates).toHaveLength(2);

    await cancelPerformance(sat.id, { refund: false }, SYSTEM_ACTOR);
    expect((await view()).status).toBe("confirmed");
    expect(await cancelImpact(sun.id)).toMatchObject({ orders: 1, tickets: 1, passes: 0 });
    await cancelPerformance(sun.id, { refund: false }, SYSTEM_ACTOR);
    expect((await view()).status).toBe("cancelled");
  });

  it("an online order for a pass that waits for its payment goes on", async () => {
    const { fri, sat, weekend } = await festival();
    const cart = await setPlaces({ token: null, performanceId: fri.id, ticketTypeId: weekend.id, quantity: 1 });
    await checkout({ token: cart.token!, buyer, locale: "nl", choices: [] });
    await cancelPerformance(fri.id, { refund: false }, SYSTEM_ACTOR);
    expect((await findOrder(cart.token!))!.status).toBe("pending_payment");
    expect(sat.id).toBeTruthy();
  });
});

describe("a pass at the door", () => {
  async function atTheDoor(pass: object) {
    const f = await festival(pass);
    await sell(f.fri.id, f.weekend.id);
    const t = one(await db().select().from(ticket));
    const userId = one(await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat"))).id;
    const scan = async (p: { id: string }, day: number, time: string) => {
      const scannedAt = new Date(`${year}-07-0${day}T${time}:00Z`);
      return scanQr({ code: t.code, userId, scannedAt, performanceId: p.id }, scannedAt);
    };
    return { ...f, scan };
  }

  it("per day: once on each day", async () => {
    const { fri, sat, scan } = await atTheDoor({ passScan: "per_day" });
    expect(await scan(fri, 2, "11:00")).toMatchObject({ result: "ok", counts: { checkedIn: 1, valid: 1 } });
    expect((await scan(fri, 2, "12:00")).result).toBe("duplicate");
    const counts = (await listScannablePerformances(new Date(`${year}-07-02T12:00:00Z`))).map((p) => p.counts.checkedIn);
    expect(counts).toEqual([1, 0, 0]);
    expect((await searchScanTickets(sat.id, "B")).map((h) => h.checkedInAt)).toEqual([null]);
    expect(await scan(sat, 3, "11:00")).toMatchObject({ result: "ok" });
    const again = await scan(sat, 3, "12:00");
    expect(again).toMatchObject({ result: "duplicate", firstCheckedIn: { at: new Date(`${year}-07-03T11:00:00Z`) } });
  });

  it("once: for all dates together (a wristband)", async () => {
    const { fri, sat, scan } = await atTheDoor({ passScan: "once" });
    expect(await scan(fri, 2, "11:00")).toMatchObject({ result: "ok", ticket: { passScan: "once" } });
    expect((await scan(sat, 3, "11:00")).result).toBe("duplicate");
    expect((await searchScanTickets(sat.id, "B"))[0]!.checkedInAt).toEqual(new Date(`${year}-07-02T11:00:00Z`));
  });

  it("not on a date it is not for, nor on a cancelled one, and within that date's hours", async () => {
    const { ev, fri, sat, sun, weekend, scan } = await atTheDoor({ passScan: "per_date" });
    const other = await json<{ id: string }>(
      call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-05T12:00:00+02:00`, capacity: 2 }),
    );
    expect(await scan(other, 3, "09:00")).toMatchObject({ result: "wrong_performance", performance: { id: sat.id } });
    const dates = [allDay(fri.id), { performanceId: sat.id, entryFrom: "14:00", entryUntil: null }, allDay(sun.id)];
    expect((await call("PATCH", `/ticket-types/${weekend.id}`, { dates })).status).toBe(200);
    expect((await scan(sat, 3, "11:00")).result).toBe("outside_hours");
    expect((await scan(sat, 3, "12:00")).result).toBe("ok");
    await cancelPerformance(sun.id, { refund: false }, SYSTEM_ACTOR);
    expect(await scan(sun, 4, "11:00")).toMatchObject({ result: "cancelled", ticketStatus: "valid" });
  });

  it("re-entry lets the same ticket in again, counted once", async () => {
    const { fri, day, scan } = await atTheDoor({ reentry: true });
    expect((await scan(fri, 2, "11:00")).result).toBe("ok");
    expect(await scan(fri, 2, "12:00")).toMatchObject({
      result: "reentry",
      firstCheckedIn: { at: new Date(`${year}-07-02T11:00:00Z`) },
      counts: { checkedIn: 1, valid: 1 },
    });
    // Any ticket type can have it, also without being a pass.
    expect(await json(call("PATCH", `/ticket-types/${day.id}`, { reentry: true }))).toMatchObject({ reentry: true, passScan: null });
  });
});
