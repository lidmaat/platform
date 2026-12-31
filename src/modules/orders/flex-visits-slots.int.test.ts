import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db, one } from "@/db";
import { order, orderLine, ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { findPublicEvent, findPublicPerformance, getEvent } from "@/modules/events";
import { placesTaken } from "@/modules/events/places";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import {
  addFlexPass,
  type BoxOfficeInput,
  cancelOrder,
  cancelPerformance,
  checkout,
  type CheckoutInput,
  findOrder,
  getOrderDetail,
  holdSeats,
  listScannablePerformances,
  quoteCheckout,
  removeFlexPass,
  scanQr,
  searchScanTickets,
  sellAtBoxOffice,
  setPlaces,
} from "./index";
import { listGuests } from "./guests";
import { publishedRowEvent, rowPlan, seatKeysOf } from "@test/shop";

// Flex passes (the buyer chooses the dates), cards for a number of visits, and time slots: from the basket to the door.

const api = createApi();
const year = new Date().getFullYear() + 1;
const buyer = { firstName: "An", lastName: "Peeters", email: "an@example.com", phone: null };
let admin: string;
let userId: string;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  userId = one(await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat"))).id;
});

const all = (dates: { id: string }[]) => dates.map((d) => ({ performanceId: d.id, entryFrom: null, entryUntil: null }));

/** Four evenings with free places, a ticket of € 10 and what `type` adds. */
async function week(type: (dates: { id: string }[]) => object, capacity: number | null = 5) {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Filmweek" } }));
  const dates: { id: string; slug: string }[] = [];
  for (const day of [1, 2, 3, 4])
    dates.push(await json(call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-0${day}T20:00:00+02:00`, capacity })));
  const add = async (body: object) => {
    const res = await call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "T" }, pricing: "fixed", priceCents: 1000, ...body });
    expect(res.status).toBe(201);
    return (await json<{ id: string }>(res)).id;
  };
  const single = await add({});
  const special = await add(type(dates));
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { ev, dates, ids: dates.map((d) => d.id), single, special };
}
const flexWeek = (over: object = {}, capacity?: number) => week(() => ({ priceCents: 2000, flexDates: 3, ...over }), capacity);

const taken = async (ids: string[]) => {
  const map = await placesTaken(db(), ids, new Date());
  return ids.map((id) => (map.get(id)?.held ?? 0) + (map.get(id)?.sold ?? 0));
};
const buy = (token: string, more: Partial<CheckoutInput> = {}) => checkout({ token, buyer, locale: "nl", choices: [], ...more });
const sell = (performanceId: string, more: Partial<BoxOfficeInput>, now?: Date) =>
  sellAtBoxOffice({ performanceId, seats: [], places: [], buyer, locale: "nl", payment: "cash", ...more }, SYSTEM_ACTOR, now);
const tickets = () => db().select().from(ticket).orderBy(asc(ticket.createdAt), asc(ticket.id));
const at = (day: number, time: string) => new Date(`${year}-07-0${day}T${time}:00+02:00`);
const scan = (code: string, performanceId: string, when: Date) => scanQr({ code, userId, scannedAt: when, performanceId }, when);

describe("a flex pass", () => {
  it("takes a place on each chosen date, for one price", async () => {
    const { ids, special, ev } = await flexWeek();
    const cart = await addFlexPass({ token: null, ticketTypeId: special, performanceIds: [ids[0]!, ids[2]!, ids[3]!] });
    expect(cart.totalCents).toBe(2000);
    expect(cart.places).toEqual([]);
    expect(cart.flexPasses).toMatchObject([
      { unitPriceCents: 2000, dates: [ids[0], ids[2], ids[3]].map((performanceId) => ({ performanceId })) },
    ]);
    expect(await taken(ids)).toEqual([1, 0, 1, 1]);
    expect((await findPublicEvent(ev.slug)) as object).toMatchObject({ flexPasses: [{ flexDates: 3, dates: [{}, {}, {}, {}] }] });
    expect((await removeFlexPass(cart.token!, cart.flexPasses[0]!.id)).flexPasses).toEqual([]);
    expect(await taken(ids)).toEqual([0, 0, 0, 0]);
  });

  it("wants as many different dates as it is for", async () => {
    const { ids, special } = await flexWeek();
    const choose = async (...n: number[]) =>
      (await failure(addFlexPass({ token: null, ticketTypeId: special, performanceIds: n.map((i) => ids[i]!) }))).code;
    expect(await choose(0, 1)).toBe("flex_choice_invalid");
    expect(await choose(0, 1, 1)).toBe("flex_choice_invalid");
    expect(await choose(0, 1, 2, 3)).toBe("flex_choice_invalid");
    // Not for one date, and not as ordinary places.
    expect((await failure(setPlaces({ token: null, performanceId: ids[0]!, ticketTypeId: special, quantity: 1 }))).code).toBeTruthy();
  });

  it("goes to one of two buyers when a date has one place left", async () => {
    const { ids, special, single } = await flexWeek({}, 2);
    await sell(ids[1]!, { places: [{ ticketTypeId: single, quantity: 1 }] });
    const [first, second] = [ids.slice(0, 3), ids.slice(1)];
    const results = await Promise.allSettled([
      addFlexPass({ token: null, ticketTypeId: special, performanceIds: first }),
      addFlexPass({ token: null, ticketTypeId: special, performanceIds: second }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find((r) => r.status === "rejected");
    expect(refused).toMatchObject({ reason: { code: "places_not_available", problems: [{ path: ids[1] }] } });
    expect((await taken(ids))[1]).toBe(2);
  });

  it("gives a ticket per date in the buyer's name, to the cent, and is one ticket for the limits", async () => {
    const { ids, special } = await flexWeek({ requiresAttendeeName: true, maxPerOrder: 1 });
    const cart = await addFlexPass({ token: null, ticketTypeId: special, performanceIds: ids.slice(0, 3) });
    const again = addFlexPass({ token: cart.token!, ticketTypeId: special, performanceIds: ids.slice(0, 3) });
    expect((await failure(again)).code).toBe("cart_full");
    expect((await failure(buy(cart.token!))).code).toBe("attendee_names_required");
    const placed = await buy(cart.token!, { flexNames: [{ id: cart.flexPasses[0]!.id, name: "Bo Maes" }], expectedTotalCents: 2000 });
    expect(placed.totalCents).toBe(2000);
    const lines = await db().select().from(orderLine);
    expect(lines.map((l) => l.unitPriceCents).sort()).toEqual([666, 667, 667]);
    expect((await findOrder(cart.token!))!.lines).toMatchObject([{ quantity: 1, priceCents: 2000, passDates: [{}, {}, {}] }]);
  });

  it("is sold at the box office, scanned on each date, and cancelled as a whole", async () => {
    const { ids, special } = await flexWeek();
    const sold = await sell(ids[0]!, { flexPasses: [{ ticketTypeId: special, performanceIds: ids.slice(1) }], expectedTotalCents: 2000 });
    expect(await taken(ids)).toEqual([0, 1, 1, 1]);
    const own = await tickets();
    expect(own).toHaveLength(3);
    expect(new Set(own.map((t) => t.familyId)).size).toBe(1);
    const second = own.find((t) => t.performanceId === ids[1])!;
    expect(await scan(second.code, ids[1]!, at(2, "19:30"))).toMatchObject({ result: "ok", counts: { valid: 1, checkedIn: 1 } });
    expect(await scan(second.code, ids[2]!, at(3, "19:30"))).toMatchObject({ result: "wrong_performance" });
    expect((await failure(cancelOrder(sold.id, { ticketIds: [second.id] }, SYSTEM_ACTOR))).code).toBe("family_ticket_whole");
    // A cancelled date takes only its own ticket.
    await cancelPerformance(ids[3]!, { refund: false }, SYSTEM_ACTOR);
    expect((await tickets()).map((t) => t.status).sort()).toEqual(["cancelled", "valid", "valid"]);
    const detail = await getOrderDetail(sold.id, { withBuyerPage: false });
    expect(detail!.tickets.reduce((sum, t) => sum + t.priceCents, 0)).toBe(2000);
    await cancelOrder(sold.id, {}, SYSTEM_ACTOR);
    expect(await taken(ids)).toEqual([0, 0, 0, 0]);
  });
});

describe("a card for a number of visits", () => {
  const card = (visits = 2) => week((dates) => ({ priceCents: 3000, passScan: "visits", visits, dates: all(dates) }), 1);

  it("takes no place, so a full date does not matter", async () => {
    const { ids, special, single, dates, ev } = await card();
    await sell(ids[0]!, { places: [{ ticketTypeId: single, quantity: 1 }] });
    const cart = await setPlaces({ token: null, performanceId: ids[1]!, ticketTypeId: special, quantity: 3 });
    expect(cart.totalCents).toBe(9000);
    await buy(cart.token!);
    expect(await taken(ids)).toEqual([1, 0, 0, 0]);
    const page = await findPublicPerformance(ev.slug, dates[1]!.slug);
    expect(page).toMatchObject({ freePlaces: 1 });
  });

  it("goes in once per date, until its visits are used", async () => {
    const { ids, special } = await card();
    const sold = await sell(ids[0]!, { places: [{ ticketTypeId: special, quantity: 1 }] });
    const [own] = await tickets();
    const go = (n: number, time = "19:30") => scan(own!.code, ids[n]!, at(n + 1, time));
    expect(await go(0)).toMatchObject({ result: "ok", ticket: { visits: { total: 2, left: 1 } }, counts: { valid: 1, checkedIn: 1 } });
    expect(await go(0, "19:40")).toMatchObject({ result: "duplicate", ticket: { visits: { total: 2, left: 1 } } });
    expect(await go(2)).toMatchObject({ result: "ok", ticket: { visits: { total: 2, left: 0 } } });
    expect(await go(3)).toMatchObject({ result: "no_visits_left", ticket: { visits: { total: 2, left: 0 } } });
    // On the guest list where it came in, and always to be found at the door.
    const guests = async (n: number) => (await listGuests(ids[n]!))!.guests.length;
    expect([await guests(0), await guests(1), await guests(2)]).toEqual([1, 0, 1]);
    expect(await searchScanTickets(ids[1]!, "peeters")).toMatchObject([{ code: own!.code, checkedInAt: null }]);
    expect(await getOrderDetail(sold.id, { withBuyerPage: false })).toMatchObject({ tickets: [{ visits: { total: 2, used: 2 } }] });
  });

  it("is used up on the buyer's page after its last visit, an ordinary ticket after its first scan", async () => {
    const free = (dates: { id: string }[]) => ({
      pricing: "free",
      priceCents: undefined,
      passScan: "visits",
      visits: 2,
      dates: all(dates),
    });
    const { ids, special, ev } = await week(free);
    const type = await call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "Gratis" }, pricing: "free" });
    const ordinary = (await json<{ id: string }>(type)).id;
    const { token } = await setPlaces({ token: null, performanceId: ids[0]!, ticketTypeId: special, quantity: 1 });
    await setPlaces({ token: token!, performanceId: ids[0]!, ticketTypeId: ordinary, quantity: 1 });
    await buy(token!);
    const sold = await tickets();
    const codeOf = (typeId: string) => sold.find((t) => t.ticketTypeId === typeId)!.code;
    const usedUp = async () => {
      const shown = (await findOrder(token!))!.tickets;
      return [special, ordinary].map((id) => shown.find((t) => t.code === codeOf(id))!.usedUp);
    };
    expect(await usedUp()).toEqual([false, false]);
    await scan(codeOf(special), ids[0]!, at(1, "19:30"));
    await scan(codeOf(ordinary), ids[0]!, at(1, "19:30"));
    expect(await usedUp()).toEqual([false, true]);
    await scan(codeOf(special), ids[1]!, at(2, "19:30"));
    expect(await usedUp()).toEqual([true, true]);
  });

  it("gives the last visit once when two phones scan it", async () => {
    const { ids, special } = await card(2);
    await sell(ids[0]!, { places: [{ ticketTypeId: special, quantity: 1 }] });
    const [own] = await tickets();
    await scan(own!.code, ids[0]!, at(1, "19:30"));
    const results = await Promise.all([scan(own!.code, ids[1]!, at(2, "19:30")), scan(own!.code, ids[2]!, at(2, "19:30"))]);
    expect(results.map((r) => r.result).sort()).toEqual(["no_visits_left", "ok"]);
  });

  it("may get more dates once sold, not fewer", async () => {
    const { ids, special, ev } = await card();
    await sell(ids[0]!, { places: [{ ticketTypeId: special, quantity: 1 }] });
    const more = await json<{ id: string }>(
      call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-05T20:00:00+02:00`, capacity: 5 }),
    );
    const patch = async (dates: { id: string }[]) => (await call("PATCH", `/ticket-types/${special}`, { dates: all(dates) })).status;
    expect(await patch([...ids.map((id) => ({ id })), more])).toBe(200);
    expect(await patch(ids.map((id) => ({ id })))).toBe(409);
    expect((await call("PATCH", `/ticket-types/${special}`, { visits: 5 })).status).toBe(409);
  });
});

describe("time slots", () => {
  /** A morning of half hours at a museum, two places each. */
  async function museum() {
    const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Museum" } }));
    const typeId = (
      await json<{ id: string }>(call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "T" }, pricing: "fixed", priceCents: 500 }))
    ).id;
    const input = { day: `${year}-07-01`, lastDay: `${year}-07-02`, from: "10:00", until: "11:30", minutes: 30, capacity: 2 };
    const res = await call("POST", `/events/${ev.id}/time-slots`, input);
    expect(res.status).toBe(201);
    const slots = (await json<{ performances: { id: string; slug: string; startsAt: string; timeSlot: boolean }[] }>(res)).performances;
    expect(slots).toHaveLength(6);
    expect(slots.every((s) => s.timeSlot)).toBe(true);
    // The same again would give two of each: none is made.
    expect((await call("POST", `/events/${ev.id}/time-slots`, { ...input, from: "11:00", until: "12:00" })).status).toBe(409);
    expect((await getEvent(ev.id))!.performances).toHaveLength(6);
    expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
    return { ev, typeId, slots: slots.map((s) => s.id) };
  }

  it("are sold until they end", async () => {
    const { typeId, slots } = await museum();
    const place = (now: Date) => setPlaces({ token: null, performanceId: slots[0]!, ticketTypeId: typeId, quantity: 1 }, now);
    expect((await place(at(1, "10:20"))).totalCents).toBe(500);
    expect((await failure(place(at(1, "10:30")))).code).toBe("performance_not_on_sale");
  });

  it("are one day at the door: nobody before their slot, late is fine", async () => {
    const { typeId, slots } = await museum();
    const ticketFor = async (n: number) => {
      await sell(slots[n]!, { places: [{ ticketTypeId: typeId, quantity: 1 }] });
      return (await tickets()).find((t) => t.performanceId === slots[n])!.code;
    };
    const [first, third, tomorrow] = [await ticketFor(0), await ticketFor(2), await ticketFor(3)];
    expect(await listScannablePerformances(at(1, "10:10"))).toMatchObject([
      { id: slots[0], slots: 3, counts: { valid: 2, checkedIn: 0 } },
      { id: slots[3], slots: 3 },
    ]);
    const early = await scan(third, slots[0]!, at(1, "10:10"));
    expect(early).toMatchObject({ result: "outside_hours", entry: { from: at(1, "11:00") } });
    expect(await scan(third, slots[0]!, at(1, "11:00"))).toMatchObject({ result: "ok", counts: { valid: 2, checkedIn: 1 } });
    expect(await scan(first, slots[0]!, at(1, "11:20"))).toMatchObject({ result: "ok", counts: { valid: 2, checkedIn: 2 } });
    expect(await scan(first, slots[1]!, at(1, "11:21"))).toMatchObject({ result: "duplicate" });
    expect(await scan(tomorrow, slots[0]!, at(1, "11:20"))).toMatchObject({ result: "wrong_performance" });
    expect(await searchScanTickets(slots[0]!, "peeters")).toHaveLength(2);
  });
});

it("keeps the orders of all this whole", async () => {
  // A basket with a flex pass and an ordinary ticket, bought together.
  const { ids, special, single } = await flexWeek();
  const cart = await addFlexPass({ token: null, ticketTypeId: special, performanceIds: ids.slice(0, 3) });
  const both = await setPlaces({ token: cart.token!, performanceId: ids[0]!, ticketTypeId: single, quantity: 1 });
  expect(both.totalCents).toBe(3000);
  await buy(cart.token!, { expectedTotalCents: 3000 });
  expect(await db().select({ total: order.totalCents }).from(order)).toEqual([{ total: 3000 }]);
});

describe("a flex pass next to numbered seats", () => {
  it("never pays for a seat, online or as the type a seat starts with", async () => {
    const { eventId, performanceId, typeIds } = await publishedRowEvent(admin);
    const flexId = (
      await json<{ id: string }>(
        call("POST", `/events/${eventId}/ticket-types`, { name: { nl: "Flex" }, pricing: "fixed", priceCents: 2000, flexDates: 2 }),
      )
    ).id;
    const keys = (await seatKeysOf(performanceId)).slice(0, 3);
    const cart = await holdSeats({ token: null, performanceId, seatKeys: keys });
    const choices = keys.map((seatKey) => ({ performanceId, seatKey, ticketTypeId: flexId }));
    expect((await failure(quoteCheckout({ token: cart.token!, choices }))).code).toBe("ticket_type_not_available");
    expect((await failure(buy(cart.token!, { choices }))).code).toBe("ticket_type_not_available");
    expect((await call("PATCH", `/ticket-types/${typeIds[0]!}`, { visibility: "box_office_only" })).status).toBe(200);
    const more = holdSeats({ token: null, performanceId, seatKeys: [(await seatKeysOf(performanceId))[4]!], allowSingles: true });
    expect((await failure(more)).code).toBe("seat_not_for_sale");
  });

  it("keeps its dates without a seating plan", async () => {
    const { ids } = await week((dates) => ({ priceCents: 2000, flexDates: 2, dates: all(dates.slice(0, 3)) }));
    const venueId = (await json<{ id: string }>(call("POST", "/venues", { name: "Zaal" }))).id;
    const seatingPlanId = await rowPlan(admin, venueId);
    const plan = (id: string) => call("PATCH", `/performances/${id}`, { venueId, seatingPlanId });
    expect(await json<{ code: string }>(plan(ids[0]!))).toMatchObject({ code: "performance_in_pass" });
    expect((await plan(ids[3]!)).status).toBe(200);
  });
});
