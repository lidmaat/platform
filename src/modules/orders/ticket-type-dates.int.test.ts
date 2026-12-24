import { createApi } from "@/api/app";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, one } from "@/db";
import { checkIn, performance, ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { findPublicPerformance } from "@/modules/events/public-performance";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { checkout, findOrder, holdSeats, listScannablePerformances, scanQr, sellAtBoxOffice, setPlaces } from "./index";

// Ticket types that are only sold on some dates, with entry times per date: every way to sell keeps to them, and so does the scanner.

const api = createApi();
let admin: string;
const year = new Date().getFullYear() + 1;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });
const buyer = { firstName: "A", lastName: "B", email: "a@example.com", phone: null };

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

/** Friday and Saturday from noon; "Middag" on both, "Avond" only on Saturday, in from 18:00 to 02:00. */
async function weekend() {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Weekend" } }));
  const date = (day: number) =>
    json<{ id: string; slug: string }>(
      call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-0${day}T12:00:00+02:00`, capacity: 100 }),
    );
  const [friday, saturday] = [await date(2), await date(3)];
  const afternoon = await json<{ id: string }>(
    call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "Middag" }, pricing: "fixed", priceCents: 1000 }),
  );
  const evening = await json<{ id: string; dates: unknown }>(
    call("POST", `/events/${ev.id}/ticket-types`, {
      name: { nl: "Avond" },
      pricing: "fixed",
      priceCents: 1500,
      dates: [{ performanceId: saturday.id, entryFrom: "18:00", entryUntil: "02:00" }],
    }),
  );
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { ev, friday, saturday, afternoon, evening };
}

const sellPlace = (performanceId: string, ticketTypeId: string) =>
  sellAtBoxOffice(
    { performanceId, seats: [], places: [{ ticketTypeId, quantity: 1 }], buyer, locale: "nl", payment: "cash" },
    SYSTEM_ACTOR,
  );

describe("the dates of a ticket type", () => {
  it("are saved, changed and cleared; only dates of the event", async () => {
    const { ev, friday, saturday, evening, afternoon } = await weekend();
    const saturdayOnly = { performanceId: saturday.id, entryFrom: "18:00", entryUntil: "02:00" };
    expect(evening.dates).toEqual([saturdayOnly]);
    const patch = (dates: unknown, id = evening.id) => call("PATCH", `/ticket-types/${id}`, { dates });
    const both = [{ performanceId: friday.id, entryFrom: null, entryUntil: null }, saturdayOnly];
    expect(await json(patch(both))).toMatchObject({ dates: both });
    // Another change leaves them alone.
    expect(await json(call("PATCH", `/ticket-types/${evening.id}`, { priceCents: 1600 }))).toMatchObject({ dates: both });
    expect(await json(patch(null))).toMatchObject({ dates: null });
    expect((await patch([])).status).toBe(400);
    expect((await patch([{ ...saturdayOnly, entryFrom: "25:00" }])).status).toBe(400);
    const other = await publishedRowEvent(admin);
    const foreign = await patch([{ performanceId: other.performanceId, entryFrom: null, entryUntil: null }]);
    expect(await json(foreign)).toMatchObject({ code: "ticket_type_dates_invalid" });

    // A copy of the event has no dates: the ticket type keeps to "chosen dates", so it is not suddenly sold on all.
    await patch([saturdayOnly]);
    const copy = await json<{ ticketTypes: { dates: unknown }[] }>(call("POST", `/events/${ev.id}/duplicate`));
    expect(copy.ticketTypes.map((t) => t.dates)).toEqual([null, []]);
    expect(afternoon.id).toBeTruthy();
  });

  it("cannot lose a date that was sold", async () => {
    const { friday, saturday, evening } = await weekend();
    await sellPlace(saturday.id, evening.id);
    const res = await call("PATCH", `/ticket-types/${evening.id}`, {
      dates: [{ performanceId: friday.id, entryFrom: null, entryUntil: null }],
    });
    expect([res.status, (await json<{ code: string }>(res)).code]).toEqual([409, "ticket_type_date_sold"]);
    // Its entry times may still change.
    const later = [{ performanceId: saturday.id, entryFrom: "19:00", entryUntil: null }];
    expect(await json(call("PATCH", `/ticket-types/${evening.id}`, { dates: later }))).toMatchObject({ dates: later });
  });

  it("are what buyers see and can order", async () => {
    const { ev, friday, saturday, afternoon, evening } = await weekend();
    const names = async (slug: string) => {
      const page = await findPublicPerformance(ev.slug, slug);
      return page && "ticketTypes" in page ? page.ticketTypes.map((t) => [t.id, t.entryFrom, t.entryUntil]) : null;
    };
    expect(await names(friday.slug)).toEqual([[afternoon.id, null, null]]);
    expect(await names(saturday.slug)).toEqual([
      [afternoon.id, null, null],
      [evening.id, "18:00", "02:00"],
    ]);
    const hold = (performanceId: string) => setPlaces({ token: null, performanceId, ticketTypeId: evening.id, quantity: 1 });
    expect((await failure(hold(friday.id))).code).toBe("ticket_type_not_found");
    expect((await hold(saturday.id)).places).toHaveLength(1);
  });

  it("are checked again at checkout: a date taken off meanwhile is not sold", async () => {
    const { friday, saturday, afternoon } = await weekend();
    const cart = await setPlaces({ token: null, performanceId: friday.id, ticketTypeId: afternoon.id, quantity: 1 });
    // From "all dates" to Saturday only: the basket for Friday stays, but cannot be ordered.
    const only = { dates: [{ performanceId: saturday.id, entryFrom: null, entryUntil: null }] };
    expect((await call("PATCH", `/ticket-types/${afternoon.id}`, only)).status).toBe(200);
    expect((await failure(checkout({ token: cart.token!, buyer, locale: "nl", choices: [] }))).code).toBe("ticket_type_not_available");
  });

  it("hold at the box office, and for numbered seats", async () => {
    const { friday, evening } = await weekend();
    expect((await failure(sellPlace(friday.id, evening.id))).code).toBe("ticket_type_not_available");

    const seated = await publishedRowEvent(admin, [
      { name: { nl: "Elders" }, pricing: "fixed", priceCents: 500 },
      { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 },
    ]);
    const extra = await json<{ id: string }>(
      call("POST", `/events/${seated.eventId}/performances`, { startsAt: `${year}-03-20T20:00:00+01:00`, capacity: 5 }),
    );
    const elsewhere = { dates: [{ performanceId: extra.id, entryFrom: null, entryUntil: null }] };
    expect((await call("PATCH", `/ticket-types/${seated.typeIds[0]}`, elsewhere)).status).toBe(200);
    const [key] = await seatKeysOf(seated.performanceId);
    // The first type in the list is not sold here: the seat starts with the next one.
    const cart = await holdSeats({ token: null, performanceId: seated.performanceId, seatKeys: [key!] });
    expect(cart.seats[0]!.ticketTypeId).toBe(seated.typeIds[1]);
  });
});

describe("entry times at the door", () => {
  it("refuse outside the hours, record it, and let in within them", async () => {
    const { saturday, evening } = await weekend();
    const sale = await sellPlace(saturday.id, evening.id);
    const t = one(await db().select().from(ticket));
    const userId = one(await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat"))).id;
    const scan = (at: string) => {
      const scannedAt = new Date(at);
      return scanQr({ code: t.code, userId, scannedAt, performanceId: saturday.id }, scannedAt);
    };
    const entry = { from: new Date(`${year}-07-03T16:00:00Z`), until: new Date(`${year}-07-04T00:00:00Z`) };
    expect(await scan(`${year}-07-03T15:59:59Z`)).toMatchObject({ result: "outside_hours", entry, counts: { checkedIn: 0, valid: 1 } });
    expect(await scan(`${year}-07-04T00:00:00Z`)).toMatchObject({ result: "outside_hours" });
    expect(await scan(`${year}-07-03T16:00:00Z`)).toMatchObject({ result: "ok" });
    expect(await scan(`${year}-07-03T16:05:00Z`)).toMatchObject({ result: "duplicate" });
    const rows = await db().select().from(checkIn).orderBy(checkIn.scannedAt);
    expect(rows.map((r) => r.result)).toEqual(["outside_hours", "ok", "duplicate", "outside_hours"]);
    expect((await findOrder(sale.token))!.tickets[0]).toMatchObject({ entryFrom: "18:00", entryUntil: "02:00" });
  });

  it("a long date stays on the scanner until its end", async () => {
    const { saturday } = await weekend();
    const listed = async (at: string) => (await listScannablePerformances(new Date(at))).some((p) => p.id === saturday.id);
    expect(await listed(`${year}-07-03T19:00:00Z`)).toBe(false);
    await db()
      .update(performance)
      .set({ endsAt: new Date(`${year}-07-04T00:00:00Z`) })
      .where(eq(performance.id, saturday.id));
    expect(await listed(`${year}-07-03T19:00:00Z`)).toBe(true);
    expect(await listed(`${year}-07-04T00:01:00Z`)).toBe(false);
  });
});
