import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { ticket } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { apiCall, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { createApi } from "@/api/app";
import { cancelOrder, eventSales, getHall, holdSeats, listOrders, sellAtBoxOffice } from "./index";

// The live hall: who sits where, who is in, who is still coming.

const api = createApi();
let admin: string;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("getHall", () => {
  it("shows the seats, the tickets with their buyers, who is in, and who holds a seat", async () => {
    const { performanceId, typeIds, eventSlug } = await publishedRowEvent(admin);
    const keys = await seatKeysOf(performanceId);
    const sale = (seatKeys: string[], lastName: string, payment: "cash" | "online" = "cash") =>
      sellAtBoxOffice(
        {
          performanceId,
          seats: seatKeys.map((seatKey) => ({ seatKey, ticketTypeId: typeIds[0]! })),
          places: [],
          buyer: { firstName: "An", lastName, email: null, phone: null },
          locale: "nl",
          payment,
        },
        SYSTEM_ACTOR,
      );
    await sale([keys[0]!, keys[1]!], "Peeters");
    await sale([keys[2]!, keys[3]!], "Claes", "online");
    await holdSeats({ token: null, performanceId, seatKeys: [keys[4]!] });
    await apiCall(api, "POST", `/performances/${performanceId}/seats/block`, {
      cookie: admin,
      body: { seatKeys: [keys[5]], reason: "Regie" },
    });
    const [first] = await db().select().from(ticket).orderBy(ticket.createdAt, ticket.id);
    await db().update(ticket).set({ firstCheckedInAt: new Date() }).where(eq(ticket.id, first!.id));

    const hall = (await getHall(performanceId))!;
    expect(hall.room).toMatch(new RegExp(`^performance:${eventSlug}/`));
    expect(hall.counts).toEqual({ sold: 2, checkedIn: 1, held: 3, free: 0, blocked: 1 });
    expect(hall.seats!.states).toMatchObject({ [keys[0]!]: "sold", [keys[2]!]: "held", [keys[4]!]: "held", [keys[5]!]: "blocked" });
    expect(hall.seats!.blockReasons).toEqual({ [keys[5]!]: "Regie" });
    expect(hall.tickets.map((t) => [t.buyerName, t.seatKey, !!t.checkedInAt])).toEqual([
      ["An Peeters", keys[0], true],
      ["An Peeters", keys[1], false],
    ]);
    // The order waiting for payment has a buyer to show; a basket does not.
    expect(Object.keys(hall.holders).sort()).toEqual([keys[2], keys[3]].sort());
    expect(hall.holders[keys[2]!]).toMatchObject({ buyerName: "An Claes" });
  });

  it("adds up an event: money in less money back, tickets, orders, and per date what is sold, in and free", async () => {
    const { performanceId, typeIds, eventId } = await publishedRowEvent(admin);
    const other = await publishedRowEvent(admin);
    const keys = await seatKeysOf(performanceId);
    const sell = (perf: string, type: string, seatKeys: string[]) =>
      sellAtBoxOffice(
        {
          performanceId: perf,
          seats: seatKeys.map((seatKey) => ({ seatKey, ticketTypeId: type })),
          places: [],
          buyer: { firstName: "An", lastName: "Peeters", email: null, phone: null },
          locale: "nl",
          payment: "cash",
        },
        SYSTEM_ACTOR,
      );
    const sold = await sell(performanceId, typeIds[0]!, [keys[0]!, keys[1]!]);
    await sell(other.performanceId, other.typeIds[0]!, [(await seatKeysOf(other.performanceId))[0]!]);
    const [first] = await db().select().from(ticket).where(eq(ticket.performanceId, performanceId)).orderBy(ticket.createdAt, ticket.id);
    await cancelOrder(sold.id, { ticketIds: [first!.id], refund: { amountCents: 1250 } }, SYSTEM_ACTOR);

    const sales = await eventSales(eventId);
    expect(sales).toMatchObject({ revenueCents: 1250, tickets: 1, orders: 1 });
    expect(sales.performances.get(performanceId)).toEqual({ tickets: 1, checkedIn: 0, free: 5 });
    expect((await listOrders({ eventId }, 1)).orders.map((o) => o.id)).toEqual([sold.id]);
  });

  it("shows a seat of a basket whose time is over as free, and knows no unknown performance", async () => {
    const { performanceId } = await publishedRowEvent(admin);
    const keys = await seatKeysOf(performanceId);
    await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!] }, new Date(Date.now() - 60 * 60_000));
    const hall = (await getHall(performanceId))!;
    expect(hall.seats!.states[keys[0]!]).toBe("available");
    expect(hall.counts).toMatchObject({ held: 0, free: 6 });
    expect(await getHall("019e0000-0000-7000-8000-000000000000")).toBeNull();
  });
});
