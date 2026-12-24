import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { defaultNameCard } from "@/core/name-cards";
import { db } from "@/db";
import { event } from "@/db/schema";
import { cleanupUnusedFiles } from "@/modules/files";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { apiCall, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";

// The files of a date (design doc 05 §7): the guest list as CSV and the name cards as PDF, and the name card design.

const api = createApi();
const ORIGIN = "http://localhost:3000";
const call = (cookie: string, method: string, path: string, body?: object) => apiCall(api, method, path, { cookie, body });
let admin: string;
let eventId: string;
let performanceId: string;
let adult: string;
let keys: string[];

const sell = (seats: string[], buyer: object) =>
  call(admin, "POST", "/box-office/orders", {
    performanceId,
    locale: "nl",
    payment: "cash",
    buyer,
    seats: seats.map((seatKey) => ({ seatKey, ticketTypeId: adult })),
  });

async function uploadImage(width: number, height: number): Promise<string> {
  const data = await sharp({ create: { width, height, channels: 3, background: "#7a2030" } })
    .png()
    .toBuffer();
  const form = new FormData();
  form.append("purpose", "image");
  form.append("file", new File([new Uint8Array(data)], "bear.png"));
  const res = await api.request(`${ORIGIN}/api/v1/files`, { method: "POST", headers: { origin: ORIGIN, cookie: admin }, body: form });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  const shop = await publishedRowEvent(admin);
  ({ eventId, performanceId } = shop);
  adult = shop.typeIds[0]!;
  keys = await seatKeysOf(performanceId);
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("GET /performances/{id}/guests.csv", () => {
  it("lists every valid ticket by name, for Excel", async () => {
    expect((await sell([keys[2]!], { firstName: "Mia", lastName: "Willems", email: "mia@example.com" })).status).toBe(201);
    expect((await sell([keys[0]!, keys[1]!], { firstName: "Jan", lastName: "=Janssens", phone: "+32 470 00 00 00" })).status).toBe(201);

    const res = await call(admin, "GET", `/performances/${performanceId}/guests.csv?locale=nl`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename=".+\.csv"$/);
    const lines = (await res.text()).replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines[0]).toBe("Bestelling;Achternaam;Voornaam;Naam op ticket;E-mail;Telefoon;Tarief;Rij/tafel;Plaats;Prijs;Kanaal;Binnen om");
    expect(lines.slice(1).map((l) => l.split(";").slice(1, 10))).toEqual([
      // A name that would be a formula starts with a quote; so does the phone number. A comma (the price) is quoted.
      ["'=Janssens", "Jan", "", "", "'+32 470 00 00 00", "Volwassene", "A", "1", '"12,50"'],
      ["'=Janssens", "Jan", "", "", "'+32 470 00 00 00", "Volwassene", "A", "2", '"12,50"'],
      ["Willems", "Mia", "", "mia@example.com", "", "Volwassene", "A", "3", '"12,50"'],
    ]);
  });

  it("is for staff who see orders", async () => {
    const scanner = await signInAs("scanner");
    expect((await call(scanner, "GET", `/performances/${performanceId}/guests.csv`)).status).toBe(403);
    expect((await call(admin, "GET", "/performances/not-an-id/guests.csv")).status).toBe(404);
  });
});

describe("name cards", () => {
  it("saves a design with a background, keeps the image and prints the cards", async () => {
    expect((await call(admin, "GET", `/performances/${performanceId}/name-cards.pdf`)).status).toBe(404);
    expect(await (await call(admin, "GET", `/events/${eventId}/name-card`)).json()).toEqual({ design: null, background: null });

    const fileId = await uploadImage(880, 560);
    const design = { ...defaultNameCard(), per: "order" as const };
    const saved = await call(admin, "PUT", `/events/${eventId}/name-card`, { design, backgroundFileId: fileId });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ design, background: { id: fileId } });
    expect((await (await call(admin, "GET", "/audit?group=event")).json()).events[0]).toMatchObject({ action: "event.name_card_update" });
    // In use: the nightly cleanup leaves it, even a day later.
    await cleanupUnusedFiles(new Date(Date.now() + 2 * 86_400_000));
    expect((await call(admin, "GET", `/events/${eventId}/name-card`)).status).toBe(200);
    expect(await (await call(admin, "GET", `/events/${eventId}/name-card`)).json()).toMatchObject({ background: { id: fileId } });

    expect((await sell([keys[0]!, keys[1]!], { firstName: "Jan", lastName: "Janssens", email: "jan@example.com" })).status).toBe(201);
    const pdf = await call(admin, "GET", `/performances/${performanceId}/name-cards.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    const bytes = Buffer.from(await pdf.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.includes(Buffer.from("/Subtype /Image"))).toBe(true);

    // A copy of the event keeps the design.
    const copy = await (await call(admin, "POST", `/events/${eventId}/duplicate`)).json();
    expect(await (await call(admin, "GET", `/events/${copy.id}/name-card`)).json()).toMatchObject({ design, background: { id: fileId } });
  });

  it("removes the design, and refuses what does not fit", async () => {
    const design = defaultNameCard();
    expect((await call(admin, "PUT", `/events/${eventId}/name-card`, { design, backgroundFileId: null })).status).toBe(200);
    expect((await call(admin, "PUT", `/events/${eventId}/name-card`, { design: null, backgroundFileId: null })).status).toBe(200);
    expect((await db().select({ nameCard: event.nameCard }).from(event)).every((e) => e.nameCard === null)).toBe(true);

    const tooWide = { ...design, fields: [{ ...design.fields[0]!, x: 0.5, width: 0.8 }, design.fields[1]] };
    expect((await call(admin, "PUT", `/events/${eventId}/name-card`, { design: tooWide, backgroundFileId: null })).status).toBe(400);
    const swapped = { ...design, fields: [design.fields[1], design.fields[0]] };
    expect((await call(admin, "PUT", `/events/${eventId}/name-card`, { design: swapped, backgroundFileId: null })).status).toBe(400);
    const unknownFile = "0190a3c4-0000-7000-8000-000000000000";
    expect((await call(admin, "PUT", `/events/${eventId}/name-card`, { design, backgroundFileId: unknownFile })).status).toBe(400);

    const boxOffice = await signInAs("box_office");
    expect((await call(boxOffice, "PUT", `/events/${eventId}/name-card`, { design, backgroundFileId: null })).status).toBe(403);
  });

  it("prints a page that says nobody comes yet", async () => {
    await call(admin, "PUT", `/events/${eventId}/name-card`, { design: defaultNameCard(), backgroundFileId: null });
    const pdf = await call(admin, "GET", `/performances/${performanceId}/name-cards.pdf`);
    expect(pdf.status).toBe(200);
  });
});
