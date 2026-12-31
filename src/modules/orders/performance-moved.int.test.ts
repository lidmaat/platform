import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { emailLog } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { apiCall, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { cancelOrder, countFailedConfirmations, resendFailedConfirmations, sellAtBoxOffice } from "./index";

// A date that moves: the buyers hear the old and the new time and place, when staff asks for it.

const api = createApi();
const year = new Date().getFullYear() + 1;
let admin: string;
let dateId: string;
let typeId: string;
let hallId: string;
const call = (method: string, path: string, body?: object) => apiCall(api, method, path, { cookie: admin, body });
const made = async (path: string, body: object) => (await json<{ id: string }>(call("POST", path, body))).id;

const sell = (email: string | null, quantity = 1) =>
  sellAtBoxOffice(
    {
      performanceId: dateId,
      seats: [],
      places: [{ ticketTypeId: typeId, quantity }],
      buyer: { firstName: "An", lastName: "Peeters", email, phone: null },
      locale: "nl",
      payment: "cash",
    },
    SYSTEM_ACTOR,
  );
const move = (body: object) => call("PATCH", `/performances/${dateId}`, body);
const mails = () => db().select().from(emailLog).where(eq(emailLog.template, "performanceMoved")).orderBy(emailLog.toEmail);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  hallId = await made("/venues", { name: "Oude zaal" });
  const id = await made("/events", { title: { nl: "Concert" } });
  dateId = await made(`/events/${id}/performances`, { startsAt: `${year}-07-01T20:00:00+02:00`, venueId: hallId, capacity: 50 });
  typeId = await made(`/events/${id}/ticket-types`, { name: { nl: "T" }, pricing: "fixed", priceCents: 1000 });
  await call("POST", `/events/${id}/status`, { status: "published" });
});

describe("a date that moves", () => {
  it("counts the orders to mail, and those without an address", async () => {
    await sell("an@example.com", 2);
    await sell(null);
    await cancelOrder((await sell("gone@example.com")).id, {}, SYSTEM_ACTOR);
    expect(await json(call("GET", `/performances/${dateId}/buyers`))).toEqual({ orders: 1, withoutEmail: 1 });
  });

  it("mails each order once with the old and new time and venue, when asked", async () => {
    await sell("an@example.com", 2);
    await sell("bo@example.com");
    await sell(null);
    const venueId = await made("/venues", { name: "Nieuwe zaal" });
    expect((await move({ startsAt: `${year}-07-02T19:30:00+02:00`, venueId, capacity: 50, tellBuyers: true })).status).toBe(200);
    const sent = await mails();
    expect(sent.map((m) => m.toEmail)).toEqual(["an@example.com", "bo@example.com"]);
    expect(sent[0]!.orderId).not.toBeNull();
    expect(sent[0]!.previewData).toMatchObject({
      eventTitle: "Concert",
      was: { when: expect.stringMatching(/1 juli.*20:00/), venue: "Oude zaal" },
      now: { when: expect.stringMatching(/2 juli.*19:30/), venue: "Nieuwe zaal" },
      token: "hidden",
    });
  });

  it("mails nobody without asking, or when time and place stay", async () => {
    await sell("an@example.com");
    await move({ startsAt: `${year}-07-02T19:30:00+02:00` });
    await move({ label: { nl: "Première" }, tellBuyers: true });
    expect(await mails()).toEqual([]);
  });

  it("counts a failed mail like a failed confirmation, and sends it again", async () => {
    await sell("an@example.com");
    await db().update(emailLog).set({ status: "sent" });
    await move({ startsAt: `${year}-07-02T19:30:00+02:00`, tellBuyers: true });
    await db().update(emailLog).set({ status: "failed" }).where(eq(emailLog.template, "performanceMoved"));
    expect(await countFailedConfirmations()).toBe(1);
    expect(await resendFailedConfirmations(SYSTEM_ACTOR)).toEqual({ resent: 1, skipped: 0 });
    const [first, again] = await mails();
    expect(again).toMatchObject({ status: "queued", toEmail: "an@example.com", previewData: first!.previewData });
    expect(await countFailedConfirmations()).toBe(0);
  });
});
