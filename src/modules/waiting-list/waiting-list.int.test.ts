import { asc, eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { emailLog, seat, ticketType, waitingListEntry } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { standingOfPerformance } from "@/modules/events/places";
import { cancelOrder, checkout, expireCarts, getCart, holdSeats, sellAtBoxOffice, setPlaces } from "@/modules/orders";
import { unsealOrNull } from "@/server/seal";
import { apiCall, failure, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import {
  findWaiting,
  joinWaitingList,
  leaveWaitingList,
  listWaiting,
  offerFreePlaces,
  openOffer,
  pruneWaitingLists,
  removeFromWaitingList,
} from "./index";

// The waiting list of a sold-out date: who gets places that come free, for how long, and that nobody else can take them meanwhile.

const api = createApi();
const year = new Date().getFullYear() + 1;
const buyer = { firstName: "An", lastName: "Peeters", email: "an@example.com", phone: null };
const HOUR = 3600_000;
const later = (hours: number) => new Date(Date.now() + hours * HOUR);
let admin: string;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

/** One evening with free places, all sold (one order per place). */
async function soldOut(capacity = 3) {
  const ev = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: "Concert" } }));
  const date = await json<{ id: string; slug: string }>(
    call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-01T20:00:00+02:00`, capacity }),
  );
  const type = await json<{ id: string }>(
    call("POST", `/events/${ev.id}/ticket-types`, { name: { nl: "T" }, pricing: "fixed", priceCents: 1000 }),
  );
  expect((await call("PATCH", `/events/${ev.id}`, { waitingList: true, offerHours: 12 })).status).toBe(200);
  expect((await call("POST", `/events/${ev.id}/status`, { status: "published" })).status).toBe(200);
  const orders: string[] = [];
  for (let i = 0; i < capacity; i++) orders.push((await sell(date.id, type.id)).id);
  return { ev, date, typeId: type.id, orders };
}
const sell = (performanceId: string, ticketTypeId: string) =>
  sellAtBoxOffice(
    { performanceId, seats: [], places: [{ ticketTypeId, quantity: 1 }], buyer, locale: "nl", payment: "cash" },
    SYSTEM_ACTOR,
  );
const join = (performanceId: string, name: string, ticketTypeId: string, quantity: number) =>
  joinWaitingList({
    performanceId,
    firstName: name,
    lastName: "X",
    email: `${name}@example.com`,
    locale: "nl",
    tickets: [{ ticketTypeId, quantity }],
  });
const entries = () => db().select().from(waitingListEntry).orderBy(asc(waitingListEntry.createdAt));
const tokenOf = async (name: string) =>
  unsealOrNull((await entries()).find((e) => e.firstName === name)!.tokenSealed, "waiting-token") as string;
const standing = async (eventId: string, now?: Date) => (await listWaiting(eventId, now)).map((w) => `${w.firstName}:${w.standing}`);
const mails = async () =>
  (await db().select().from(emailLog).orderBy(asc(emailLog.createdAt), asc(emailLog.id)))
    .filter((m) => m.template.startsWith("waiting"))
    .map((m) => `${m.toEmail.split("@")[0]}:${m.template}`);
const cancel = (id: string) => cancelOrder(id, {}, SYSTEM_ACTOR);

describe("joining the waiting list", () => {
  it("is for a sold-out date of an event that has one", async () => {
    const { ev, date, typeId, orders } = await soldOut();
    await join(date.id, "bo", typeId, 2);
    expect(await standing(ev.id)).toEqual(["bo:waiting"]);
    expect((await failure(join(date.id, "cis", typeId, 99))).code).toBe("cart_full");
    await removeFromWaitingList((await entries())[0]!.id, SYSTEM_ACTOR);
    await cancel(orders[0]!);
    expect((await failure(join(date.id, "cis", typeId, 1))).code).toBe("waiting_list_closed");
    // Two do not fit in the one place that is free.
    await join(date.id, "cis", typeId, 2);
    expect((await call("PATCH", `/events/${ev.id}`, { waitingList: false })).status).toBe(200);
    expect((await failure(join(date.id, "dirk", typeId, 2))).code).toBe("waiting_list_closed");
  });

  it("keeps the place of an address that is on it, and answers the same", async () => {
    const { ev, date, typeId } = await soldOut();
    const body = {
      ...{ eventSlug: ev.slug, performanceSlug: date.slug, firstName: "Bo", lastName: "Maes", locale: "nl" },
      tickets: [{ ticketTypeId: typeId, quantity: 1 }],
    };
    const first = await apiCall(api, "POST", "/waiting-list", { body: { ...body, email: "Bo@Example.com" } });
    const second = await apiCall(api, "POST", "/waiting-list", {
      body: { ...body, email: "bo@example.com", tickets: [{ ticketTypeId: typeId, quantity: 3 }] },
    });
    expect([first.status, second.status, await first.text(), await second.text()]).toEqual([202, 202, "", ""]);
    expect(await entries()).toMatchObject([{ email: "bo@example.com", quantity: 1 }]);
    expect(await mails()).toEqual(["bo:waitingJoined", "bo:waitingJoined"]);
  });
});

describe("places that come free", () => {
  it("go to the first one whose number fits, by mail, and are kept from other buyers", async () => {
    const { ev, date, typeId, orders } = await soldOut();
    await join(date.id, "bo", typeId, 2);
    await join(date.id, "cis", typeId, 1);
    await join(date.id, "dirk", typeId, 1);
    expect(await offerFreePlaces()).toEqual({ offered: 0, ended: 0 });
    await cancel(orders[0]!);
    // Before the worker has offered it nobody else can have it.
    const grab = () => setPlaces({ token: null, performanceId: date.id, ticketTypeId: typeId, quantity: 1 });
    expect((await failure(grab())).code).toBe("places_not_available");
    expect(await offerFreePlaces()).toEqual({ offered: 1, ended: 0 });
    expect(await standing(ev.id)).toEqual(["bo:waiting", "cis:offered", "dirk:waiting"]);
    expect((await mails()).at(-1)).toBe("cis:waitingOffer");
    expect((await failure(grab())).code).toBe("places_not_available");
    // Twice the worker is one offer.
    expect(await offerFreePlaces()).toEqual({ offered: 0, ended: 0 });

    const page = await findWaiting(await tokenOf("cis"));
    expect(page).toMatchObject({ standing: "offered", quantity: 1 });
    expect(page!.offerUntil!.getTime() - Date.now()).toBeGreaterThan(11.9 * HOUR);
    const { cartToken } = await openOffer(await tokenOf("cis"));
    expect(await getCart(cartToken)).toMatchObject({ totalCents: 1000, places: [{ quantity: 1 }] });
    await checkout({ token: cartToken, buyer: { ...buyer, email: "cis@example.com" }, locale: "nl", choices: [] });
    expect((await findWaiting(await tokenOf("cis")))!.standing).toBe("ordered");
    expect((await failure(leaveWaitingList(await tokenOf("cis")))).code).toBe("waiting_list_no_offer");

    // Who bought can wait for more places, behind the others.
    await join(date.id, "cis", typeId, 2);
    expect(await standing(ev.id)).toEqual(["bo:waiting", "dirk:waiting", "cis:waiting"]);
    expect(await findWaiting(await tokenOf("cis"))).toMatchObject({ standing: "waiting", quantity: 2 });
    expect((await mails()).at(-1)).toBe("cis:waitingJoined");
  });

  it("go to the next when the offer runs out, and when someone says no", async () => {
    const { ev, date, typeId, orders } = await soldOut();
    for (const name of ["bo", "cis", "dirk"]) await join(date.id, name, typeId, 1);
    await cancel(orders[0]!);
    await offerFreePlaces();
    const after = later(12.1);
    // The worker ends baskets, then offers.
    await expireCarts(after);
    expect(await offerFreePlaces(after)).toEqual({ offered: 1, ended: 1 });
    expect(await standing(ev.id, after)).toEqual(["bo:expired", "cis:offered", "dirk:waiting"]);
    expect((await mails()).slice(-2).sort()).toEqual(["bo:waitingOver", "cis:waitingOffer"]);
    await leaveWaitingList(await tokenOf("cis"), after);
    await expireCarts(after);
    expect(await offerFreePlaces(after)).toEqual({ offered: 1, ended: 0 });
    expect(await standing(ev.id, after)).toEqual(["bo:expired", "cis:left", "dirk:offered"]);
    // Who had one may come back, at the end of the line.
    await join(date.id, "bo", typeId, 1);
    expect(await standing(ev.id, after)).toEqual(["bo:expired", "cis:left", "dirk:offered", "bo:waiting"]);
  });

  it("can still be sold at the box office before they are offered", async () => {
    const { ev, date, typeId, orders } = await soldOut();
    await join(date.id, "bo", typeId, 1);
    await cancel(orders[0]!);
    await sell(date.id, typeId);
    expect(await offerFreePlaces()).toEqual({ offered: 0, ended: 0 });
    expect(await standing(ev.id)).toEqual(["bo:waiting"]);
  });

  it("are open to all again when nobody waiting can have them", async () => {
    const { date, typeId, orders } = await soldOut();
    await join(date.id, "bo", typeId, 3);
    await cancel(orders[0]!);
    // One free place does not fit three: the public may have it.
    expect((await setPlaces({ token: null, performanceId: date.id, ticketTypeId: typeId, quantity: 1 })).totalCents).toBe(1000);
  });

  it("with numbered seats are seats, kept for the one they are offered to", async () => {
    const { eventId, performanceId, typeIds } = await publishedRowEvent(admin);
    expect((await call("PATCH", `/events/${eventId}`, { waitingList: true })).status).toBe(200);
    const keys = await seatKeysOf(performanceId);
    const sold: string[] = [];
    for (const seatKey of keys)
      sold.push(
        (
          await sellAtBoxOffice(
            {
              ...{ performanceId, places: [], buyer, locale: "nl", payment: "cash", allowSingles: true },
              seats: [{ seatKey, ticketTypeId: typeIds[0]! }],
            },
            SYSTEM_ACTOR,
          )
        ).id,
      );
    await joinWaitingList({ performanceId, firstName: "bo", lastName: "X", email: "bo@example.com", locale: "nl", quantity: 2 });
    await cancel(sold[1]!);
    expect(await offerFreePlaces()).toEqual({ offered: 0, ended: 0 });
    await cancel(sold[2]!);
    const grab = holdSeats({ token: null, performanceId, seatKeys: [keys[1]!], allowSingles: true });
    expect((await failure(grab)).code).toBe("seat_taken");
    expect(await offerFreePlaces()).toEqual({ offered: 1, ended: 0 });
    expect(await findWaiting(await tokenOf("bo"))).toMatchObject({ standing: "offered", seats: [{ label: "2" }, { label: "3" }] });
  });
});

it("gives the basket to the browser with the link, and forgets everyone after the date", async () => {
  const { ev, date, typeId, orders } = await soldOut();
  await join(date.id, "bo", typeId, 1);
  const open = async () => apiCall(api, "POST", "/waiting-list/open", { body: { token: await tokenOf("bo") } });
  expect(await json<{ code: string }>(open())).toMatchObject({ code: "waiting_list_no_offer" });
  await cancel(orders[0]!);
  await offerFreePlaces();
  const res = await open();
  expect(await res.clone().json()).toEqual({ eventSlug: ev.slug });
  expect(res.headers.get("set-cookie")).toContain("HttpOnly");
  const [entry] = await entries();
  expect((await call("DELETE", `/waiting-list-entries/${entry!.id}`)).status).toBe(204);
  expect(await standing(ev.id)).toEqual(["bo:left"]);
  expect(await pruneWaitingLists()).toBe(0);
  expect(await pruneWaitingLists(new Date(`${year}-07-03T20:00:00+02:00`))).toBe(1);
});

describe("a waiting list that does not fit", () => {
  it("does not count free seats no buyer can have", async () => {
    const { eventId, performanceId, typeIds } = await publishedRowEvent(admin);
    const keys = await seatKeysOf(performanceId);
    // The last three seats are a balcony that only the box office sells.
    await db()
      .update(seat)
      .set({ zoneKey: "balcony" })
      .where(inArray(seat.seatKey, keys.slice(3)));
    await db()
      .update(ticketType)
      .set({ zonePrices: { balcony: null } })
      .where(eq(ticketType.id, typeIds[0]!));
    expect((await call("PATCH", `/events/${eventId}`, { waitingList: true })).status).toBe(200);
    const sold: string[] = [];
    for (const seatKey of keys.slice(0, 3))
      sold.push(
        (
          await sellAtBoxOffice(
            {
              ...{ performanceId, places: [], buyer, locale: "nl", payment: "cash", allowSingles: true },
              seats: [{ seatKey, ticketTypeId: typeIds[0]! }],
            },
            SYSTEM_ACTOR,
          )
        ).id,
      );
    expect(await standingOfPerformance(db(), performanceId)).toMatchObject({ availability: "sold_out" });
    await joinWaitingList({ performanceId, firstName: "bo", lastName: "X", email: "bo@example.com", locale: "nl", quantity: 1 });
    expect(await offerFreePlaces()).toEqual({ offered: 0, ended: 0 });
    await cancel(sold[1]!);
    expect(await offerFreePlaces()).toEqual({ offered: 1, ended: 0 });
    expect(await findWaiting(await tokenOf("bo"))).toMatchObject({ seats: [{ label: "2" }] });
  });

  it("does not stop the offers of other dates", async () => {
    const first = await soldOut();
    const second = await soldOut();
    await join(first.date.id, "bo", first.typeId, 1);
    await join(second.date.id, "cis", second.typeId, 1);
    // Asked for when the date had seats: the entry names no ticket types.
    await db().update(waitingListEntry).set({ tickets: [] }).where(eq(waitingListEntry.firstName, "bo"));
    await cancel(first.orders[0]!);
    await cancel(second.orders[0]!);
    expect(await offerFreePlaces()).toEqual({ offered: 1, ended: 0 });
    expect(await standing(second.ev.id)).toEqual(["cis:offered"]);
  });

  it("gives an offered basket the normal time once more is added to it", async () => {
    const { ev, date, typeId, orders } = await soldOut();
    const other = await json<{ id: string }>(
      call("POST", `/events/${ev.id}/performances`, { startsAt: `${year}-07-02T20:00:00+02:00`, capacity: 5 }),
    );
    await join(date.id, "bo", typeId, 1);
    await cancel(orders[0]!);
    await offerFreePlaces();
    const { cartToken, expiresAt } = await openOffer(await tokenOf("bo"));
    expect(expiresAt.getTime()).toBeGreaterThan(later(11).getTime());
    const more = await setPlaces({ token: cartToken, performanceId: other.id, ticketTypeId: typeId, quantity: 2 });
    expect(more.expiresAt.getTime()).toBeLessThan(later(1).getTime());
  });
});
