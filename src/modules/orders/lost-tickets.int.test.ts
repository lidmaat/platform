import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { emailLog, performance } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { apiCall, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { sendLostTickets } from "./lost-tickets";
import { cancelOrder, sellAtBoxOffice } from "./index";

// Someone who lost the mail with their tickets asks for it again with only their address.

const api = createApi();
const year = new Date().getFullYear() + 1;
let dateId: string;
let typeId: string;

const sell = (email: string) =>
  sellAtBoxOffice(
    {
      performanceId: dateId,
      seats: [],
      places: [{ ticketTypeId: typeId, quantity: 1 }],
      buyer: { firstName: "An", lastName: "Peeters", email, phone: null },
      locale: "nl",
      payment: "cash",
    },
    SYSTEM_ACTOR,
  );
/** The orders that got a mail since the sale itself. */
const mailed = async () => (await db().select().from(emailLog)).filter((m) => m.template === "orderConfirmed").map((m) => m.orderId);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  const cookie = await signInAs("admin");
  const call = (method: string, path: string, body?: object) => json<{ id: string }>(apiCall(api, method, path, { cookie, body }));
  const { id } = await call("POST", "/events", { title: { nl: "Concert" } });
  dateId = (await call("POST", `/events/${id}/performances`, { startsAt: `${year}-07-01T20:00:00+02:00`, capacity: 50 })).id;
  typeId = (await call("POST", `/events/${id}/ticket-types`, { name: { nl: "T" }, pricing: "fixed", priceCents: 1000 })).id;
  await call("POST", `/events/${id}/status`, { status: "published" });
});

describe("sendLostTickets", () => {
  it("mails the tickets of every coming order of the address again, and of nobody else", async () => {
    // Staff typed a capital at the box office.
    const mine = [(await sell("an@example.com")).id, (await sell("An@Example.com")).id];
    await sell("xan@example.com");
    const cancelled = await sell("an@example.com");
    await cancelOrder(cancelled.id, {}, SYSTEM_ACTOR);
    await db().delete(emailLog);

    await sendLostTickets("an@example.com");
    expect((await mailed()).sort()).toEqual(mine.sort());
  });

  it("sends nothing for a date that is over", async () => {
    await sell("past@example.com");
    await db().delete(emailLog);
    await db()
      .update(performance)
      .set({ startsAt: new Date(Date.now() - 48 * 3600_000) })
      .where(eq(performance.id, dateId));
    await sendLostTickets("past@example.com");
    expect(await mailed()).toEqual([]);
  });

  it("mails one address at most three times an hour", async () => {
    await sell("often@example.com");
    await db().delete(emailLog);
    for (let i = 0; i < 5; i++) await sendLostTickets("often@example.com");
    expect(await mailed()).toHaveLength(3);
  });
});

describe("POST /orders/lost-tickets", () => {
  const ask = (email: string) => apiCall(api, "POST", "/orders/lost-tickets", { body: { email } });

  it("answers the same whether there is an order or not", async () => {
    await sell("known@example.com");
    await db().delete(emailLog);
    const [known, unknown] = [await ask("Known@Example.com"), await ask("unknown@example.com")];
    expect([known.status, unknown.status]).toEqual([202, 202]);
    expect(await known.text()).toBe(await unknown.text());
    await vi.waitFor(async () => expect(await mailed()).toHaveLength(1));
  });

  it("refuses what is no address", async () => {
    expect((await ask("no address")).status).toBe(400);
  });
});
