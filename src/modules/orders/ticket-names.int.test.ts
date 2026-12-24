import { createApi } from "@/api/app";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, one } from "@/db";
import { event, order, orderLine, ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { findCheckoutPage, findPublicEvent, listPublicEvents } from "@/modules/events";
import { findPublicPerformance } from "@/modules/events/public-performance";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { guestsCsv } from "./guests";
import {
  cancelOrder,
  checkout,
  findOrder,
  getOrderDetail,
  holdSeats,
  pruneOldOrders,
  renameOwnTicket,
  renderTicketPdf,
  scanQr,
  searchScanTickets,
  sellAtBoxOffice,
  setPlaces,
} from "./index";

// A name per ticket (the ticket types that ask for it), and buying online on the day itself: until the entry of a ticket type ends.

const api = createApi();
let admin: string;
const year = new Date().getFullYear() + 1;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });
const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null };
/** A time on 3 July in Brussels. */
const at = (time: string, day = "03") => new Date(`${year}-07-${day}T${time}:00+02:00`);

const refusal = async (p: Promise<unknown>) => ((await failure(p)) as { code: string }).code;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

/** 3 July from noon to two at night. Free tickets, so an order is confirmed at once. */
async function festival(type: object = {}, places = 10) {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Festival" } }));
  const date = await json<{ id: string; slug: string }>(
    call("POST", `/events/${ev.id}/performances`, {
      startsAt: `${year}-07-03T12:00:00+02:00`,
      endsAt: `${year}-07-04T02:00:00+02:00`,
      capacity: places,
    }),
  );
  const add = (body: object) => json<{ id: string }>(call("POST", `/events/${ev.id}/ticket-types`, { pricing: "free", ...body }));
  const named = await add({ name: { nl: "Op naam" }, requiresAttendeeName: true, ...type });
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  return { ev, date, named, add };
}

async function buy(performanceId: string, ticketTypeId: string, names: string[] | undefined, now?: Date) {
  const { token } = await setPlaces({ token: null, performanceId, ticketTypeId, quantity: names?.length ?? 2 }, now);
  const placed = checkout(
    { token: token!, buyer, locale: "nl", choices: [], placeNames: names && [{ performanceId, ticketTypeId, names }] },
    now,
  );
  return { token: token!, placed };
}

describe("names at checkout", () => {
  it("are needed for every ticket, and go on the tickets, the scanner, the list and the PDF", async () => {
    const { date, named } = await festival();
    const none = await buy(date.id, named.id, undefined);
    await expect(none.placed).rejects.toMatchObject({ code: "attendee_names_required" });
    await expect((await buy(date.id, named.id, ["An", " "])).placed).rejects.toMatchObject({ code: "attendee_names_required" });

    const { token, placed } = await buy(date.id, named.id, ["An Maes", " Bo "]);
    const { number } = await placed;
    const found = (await findOrder(token))!;
    expect(found.tickets.map((t) => [t.attendeeName, t.canRename])).toEqual([
      ["An Maes", false],
      ["Bo", false],
    ]);
    expect((await searchScanTickets(date.id, "maes")).map((h) => h.attendeeName)).toEqual(["An Maes"]);
    const csv = (await guestsCsv(date.id, "nl"))!.csv.split("\r\n");
    expect(csv[0]).toContain("Voornaam;Naam op ticket;");
    expect(csv.filter((l) => l.includes(number)).map((l) => l.split(";").slice(1, 4))).toEqual([
      ["Peeters", "Jan", "An Maes"],
      ["Peeters", "Jan", "Bo"],
    ]);
    expect((await renderTicketPdf(token))!.pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("are not kept for ticket types that do not ask", async () => {
    const { date, named } = await festival({ requiresAttendeeName: false });
    const { token, placed } = await buy(date.id, named.id, ["An", "Bo"]);
    await placed;
    expect((await findOrder(token))!.tickets.map((t) => t.attendeeName)).toEqual([null, null]);
  });

  it("belong to their seat, for the ticket type chosen there", async () => {
    const { performanceId, typeIds } = await publishedRowEvent(admin, [
      { name: { nl: "Gewoon" }, pricing: "free" },
      { name: { nl: "Op naam" }, pricing: "free", requiresAttendeeName: true } as never,
    ]);
    const [a, b] = (await seatKeysOf(performanceId)) as [string, string];
    const { token } = await holdSeats({ token: null, performanceId, seatKeys: [a, b] });
    const order_ = (attendeeName?: string) =>
      checkout({
        token: token!,
        buyer,
        locale: "nl",
        choices: [
          { performanceId, seatKey: a, ticketTypeId: typeIds[0]! },
          { performanceId, seatKey: b, ticketTypeId: typeIds[1]!, attendeeName },
        ],
      });
    await expect(order_()).rejects.toMatchObject({ code: "attendee_names_required" });
    await order_("An");
    const tickets = (await findOrder(token!))!.tickets;
    expect(tickets.map((t) => [t.seat!.label, t.attendeeName])).toEqual([
      ["1", null],
      ["2", "An"],
    ]);
  });

  it("are optional at the box office: an empty one is in the buyer's name", async () => {
    const { date, named } = await festival();
    const sold = await sellAtBoxOffice(
      {
        performanceId: date.id,
        seats: [],
        places: [{ ticketTypeId: named.id, quantity: 3, attendeeNames: ["", "Bo"] }],
        buyer,
        locale: "nl",
        payment: "cash",
      },
      SYSTEM_ACTOR,
    );
    const detail = (await getOrderDetail(sold.id, { withBuyerPage: false }))!;
    expect(detail.tickets.map((t) => t.attendeeName)).toEqual([null, "Bo", null]);
    expect((await searchScanTickets(date.id, sold.number)).map((h) => h.attendeeName).sort()).toEqual(["Bo", "Jan Peeters", "Jan Peeters"]);
  });

  it("go with the buyer's details of an order that was never paid", async () => {
    const { date, named } = await festival({ pricing: "fixed", priceCents: 1000 });
    const { placed } = await buy(date.id, named.id, ["An", "Bo"]);
    await placed;
    const [row] = await db().select().from(order);
    await cancelOrder(row!.id, {}, SYSTEM_ACTOR);
    expect(one(await db().select().from(orderLine)).attendeeNames).toEqual(["An", "Bo"]);
    expect(await pruneOldOrders(new Date(Date.now() + 100 * 86_400_000))).toMatchObject({ anonymised: 1 });
    expect(one(await db().select().from(orderLine)).attendeeNames).toEqual([]);
  });
});

describe("changing a name", () => {
  it("by the buyer: only when the organization allows it, until the entry begins or the ticket is scanned", async () => {
    const closed = await festival();
    const first = await buy(closed.date.id, closed.named.id, ["An"]);
    await first.placed;
    const code = (await findOrder(first.token))!.tickets[0]!.code;
    expect(await refusal(renameOwnTicket(first.token, code, "Bo"))).toBe("ticket_not_renameable");

    await call("PATCH", `/ticket-types/${closed.named.id}`, { buyerCanRename: true });
    const path = `/orders/${first.token}/tickets/${code}/name`;
    expect((await apiCall(api, "PUT", path, { body: { name: " Bo " } })).status).toBe(204);
    expect((await apiCall(api, "PUT", path, { body: { name: " " } })).status).toBe(400);
    expect((await findOrder(first.token))!.tickets[0]).toMatchObject({ attendeeName: "Bo", canRename: true });
    // Another order's secret does not open this ticket.
    const other = await buy(closed.date.id, closed.named.id, ["Cas"]);
    await other.placed;
    expect(await refusal(renameOwnTicket(other.token, code, "X"))).toBe("ticket_not_renameable");

    expect(await refusal(renameOwnTicket(first.token, code, "Dee", at("12:00")))).toBe("ticket_not_renameable");
    await renameOwnTicket(first.token, code, "Dee", at("11:59"));
    const userId = one(await db().select({ id: user.id }).from(user).limit(1)).id;
    await scanQr({ code, performanceId: closed.date.id, scannedAt: new Date(), userId });
    expect(await refusal(renameOwnTicket(first.token, code, "Eva"))).toBe("ticket_not_renameable");
  });

  it("by staff: always, for a valid ticket, and it is logged without the names", async () => {
    const { date, named } = await festival();
    const { token, placed } = await buy(date.id, named.id, ["An"]);
    await placed;
    const [row] = await db().select().from(ticket);
    const scanner = await signInAs("scanner");
    const rename = (cookie: string, name = "Bo") => apiCall(api, "PUT", `/tickets/${row!.id}/name`, { cookie, body: { name } });
    expect((await rename(scanner)).status).toBe(403);
    expect((await rename(admin)).status).toBe(204);
    expect((await findOrder(token))!.tickets[0]!.attendeeName).toBe("Bo");
    const log = await (await call("GET", "/audit?group=order")).text();
    expect(log).toContain("order.ticket_rename");
    expect(log).not.toContain('"Bo"');
    await db().update(ticket).set({ status: "cancelled" }).where(eq(ticket.id, row!.id));
    expect((await rename(admin)).status).toBe(409);
  });
});

describe("buying online after the date has started", () => {
  /** "Middag" until 17:00, "Avond" from 18:00 to 02:00, "Dag" without times. */
  async function day() {
    const { ev, date, named: whole, add } = await festival({ name: { nl: "Dag" }, requiresAttendeeName: false }, 2);
    const type = (name: string, entryFrom: string, entryUntil: string) =>
      add({ name: { nl: name }, dates: [{ performanceId: date.id, entryFrom, entryUntil }] });
    return { ev, date, whole, afternoon: await type("Middag", "12:00", "17:00"), evening: await type("Avond", "18:00", "02:00") };
  }

  it("goes on for each ticket type until its entry ends; without an end it stops at the start", async () => {
    const { ev, date, whole, afternoon, evening } = await day();
    const offered = async (now: Date) => {
      const page = await findPublicPerformance(ev.slug, date.slug, now);
      return page && "ticketTypes" in page ? page.ticketTypes.map((t) => t.name.nl) : null;
    };
    expect(await offered(at("11:00"))).toEqual(["Dag", "Middag", "Avond"]);
    expect(await offered(at("15:00"))).toEqual(["Middag", "Avond"]);
    expect(await offered(at("19:00"))).toEqual(["Avond"]);
    expect(await offered(at("02:00", "04"))).toBeNull();

    const hold = (ticketTypeId: string, now: Date, quantity = 1) =>
      setPlaces({ token: null, performanceId: date.id, ticketTypeId, quantity }, now);
    expect(await refusal(hold(whole.id, at("15:00")))).toBe("ticket_type_not_found");
    expect(await refusal(hold(afternoon.id, at("17:00")))).toBe("ticket_type_not_found");
    expect(await refusal(hold(evening.id, at("02:00", "04")))).toBe("performance_not_on_sale");
    // The places still count, late in the evening too.
    expect(await refusal(hold(evening.id, at("23:00"), 3))).toBe("places_not_available");
    const { token } = await hold(evening.id, at("23:00"), 2);
    await checkout({ token: token!, buyer, locale: "nl", choices: [] }, at("23:01"));
    expect((await findPublicEvent(ev.slug, at("23:02")))!).toMatchObject({ performances: [{ sale: "open", availability: "sold_out" }] });

    // The same on the list and at checkout.
    expect(await listPublicEvents(at("15:00"))).toMatchObject([{ performanceCount: 1 }]);
    expect((await listPublicEvents(at("03:00", "04")))[0]!.sale).toBe("ended");
    const types = (await findCheckoutPage(ev.slug, at("19:00"))) as { ticketTypes: { dates: unknown[] | null }[] };
    expect(types.ticketTypes.map((t) => t.dates?.length)).toEqual([0, 0, 1]);
  });

  it("refuses at checkout what stopped being sold meanwhile, and keeps to the organization's own end", async () => {
    const { ev, date, afternoon, evening } = await day();
    const { token } = await setPlaces({ token: null, performanceId: date.id, ticketTypeId: afternoon.id, quantity: 1 }, at("16:58"));
    expect(await refusal(checkout({ token: token!, buyer, locale: "nl", choices: [] }, at("17:01")))).toBe("ticket_type_not_available");
    await db()
      .update(event)
      .set({ salesEndAt: at("16:00") })
      .where(eq(event.id, ev.id));
    expect(await refusal(setPlaces({ token: null, performanceId: date.id, ticketTypeId: evening.id, quantity: 1 }, at("18:30")))).toBe(
      "performance_not_on_sale",
    );
  });
});
