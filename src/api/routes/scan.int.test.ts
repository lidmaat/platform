// The API first: it teaches zod about OpenAPI before any schema is made (as in the other integration tests).
import { createApi } from "@/api/app";
import { STAFF_LIMITS } from "@/api/middleware";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { checkIn, orderLine, seat, ticket } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { cancelOrder, sellAtBoxOffice, ticketQr } from "@/modules/orders";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { apiCall, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf, staffCaller } from "@test/shop";

// The scanner's API (design doc 12 M5.2): the performance list, POST /scan with every result, the manual
// search, the permission and the per-staff rate limit.

const api = createApi();
let admin: string;
let eventId: string;
let performanceId: string;
let typeIds: string[];

// Scan times a few minutes ago: the server keeps the device's clock only when it is believable (scanTime).
const minutesAgo = (minutes: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - minutes * 60_000).toISOString();
const SCANNED_AT = minutesAgo(5);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  ({ eventId, performanceId, typeIds } = await publishedRowEvent(admin));
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

/** Two seats sold at the box office, paid in cash: a confirmed order with two valid tickets. */
async function sellSeats(count = 2, lastName = "Peeters") {
  const keys = await seatKeysOf(performanceId);
  const sale = await sellAtBoxOffice(
    {
      performanceId,
      seats: keys.slice(0, count).map((seatKey) => ({ seatKey, ticketTypeId: typeIds[0]! })),
      places: [],
      buyer: { firstName: "Jan", lastName, email: null, phone: null },
      locale: "nl",
      payment: "cash",
    },
    SYSTEM_ACTOR,
  );
  const rows = await db()
    .select({ id: ticket.id, code: ticket.code, seatKey: seat.seatKey })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(eq(orderLine.orderId, sale.id))
    .orderBy(asc(ticket.id));
  return { sale, rows };
}

const postScan = (cookie: string, body: object) => apiCall(api, "POST", "/scan", { cookie, body });
const scanWith = (cookie: string, t: { code: string }, perfId = performanceId) =>
  postScan(cookie, { qr: ticketQr(t.code), performanceId: perfId, scannedAt: SCANNED_AT });
const search = (cookie: string, q: string, perfId = performanceId) =>
  apiCall(api, "GET", `/scan/performances/${perfId}/search?q=${encodeURIComponent(q)}`, { cookie });

describe("scan API access", () => {
  it("refuses no session, an account without staff access, and a role without tickets.scan", async () => {
    expect((await apiCall(api, "GET", "/scan/performances")).status).toBe(401);
    expect((await apiCall(api, "GET", "/scan/performances")).status).toBe(401);
    expect((await postScan(await signInAs(null), { qr: "x", performanceId, scannedAt: SCANNED_AT })).status).toBe(403);
    const board = await signInAs("board");
    for (const res of [
      await apiCall(api, "GET", "/scan/performances", { cookie: board }),
      await postScan(board, { qr: "x", performanceId, scannedAt: SCANNED_AT }),
      await search(board, "jan"),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "missing_permission" });
    }
    // The scanner role has it.
    expect((await apiCall(api, "GET", "/scan/performances", { cookie: await signInAs("scanner") })).status).toBe(200);
  });
});

describe("GET /scan/performances", () => {
  it("lists the live performance with its counts, and not a draft event's", async () => {
    const { rows } = await sellSeats();
    await scanWith(admin, rows[0]!);
    const call = staffCaller(admin);
    const draft = (await call<{ id: string }>("POST", "/events", { title: { nl: "Concept" } })).body;
    await call("POST", `/events/${draft.id}/performances`, { startsAt: `${new Date().getFullYear() + 1}-04-01T20:00:00+02:00` });

    const res = await apiCall(api, "GET", "/scan/performances", { cookie: admin });
    expect(res.status).toBe(200);
    const list = (await res.json()) as { id: string; eventSlug: string; startsAt: string; counts: { valid: number; checkedIn: number } }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: performanceId, counts: { valid: 2, checkedIn: 1 } });
    expect(list[0]!.startsAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("POST /scan", () => {
  it("answers ok for a first scan, with the ticket and the counts", async () => {
    const { sale, rows } = await sellSeats();
    const res = await scanWith(admin, rows[0]!);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      result: "ok",
      ticket: {
        ticketId: rows[0]!.id,
        orderNumber: sale.number,
        attendeeName: "Jan Peeters",
        ticketTypeName: { nl: "Volwassene" },
        seat: { groupKind: "row", groupLabel: "A", label: rows[0]!.seatKey!.slice(1) },
        passScan: null,
        visits: null,
      },
      counts: { valid: 2, checkedIn: 1 },
      checkedInAt: SCANNED_AT,
    });
  });

  it("answers duplicate for the second scan, with the first scan's time and scanner", async () => {
    const { rows } = await sellSeats();
    expect((await scanWith(admin, rows[0]!)).status).toBe(200);
    const res = await postScan(admin, { qr: ticketQr(rows[0]!.code), performanceId, scannedAt: minutesAgo(4) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      result: "duplicate",
      firstCheckedIn: { at: SCANNED_AT, by: "Test admin" },
      counts: { valid: 2, checkedIn: 1 },
    });
    expect((await db().select().from(checkIn)).map((r) => r.result).sort()).toEqual(["duplicate", "ok"]);
  });

  it("answers invalid for a forged or unknown qr, and stores nothing", async () => {
    await sellSeats();
    for (const qr of ["junk", ticketQr("no-such-code")]) {
      const res = await postScan(admin, { qr, performanceId, scannedAt: SCANNED_AT });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ result: "invalid" });
    }
    expect(await db().select().from(checkIn)).toHaveLength(0);
  });

  it("scans a typed code (manual search)", async () => {
    const { rows } = await sellSeats();
    const res = await postScan(admin, { code: rows[0]!.code, performanceId, scannedAt: SCANNED_AT });
    expect(res.status).toBe(200);
    expect((await res.json()).result).toBe("ok");
  });

  it("answers wrong_performance with the ticket's own date", async () => {
    const { rows } = await sellSeats();
    const year = new Date().getFullYear() + 1;
    const created = await apiCall(api, "POST", `/events/${eventId}/performances`, {
      cookie: admin,
      body: { startsAt: `${year}-03-15T20:00:00+01:00` },
    });
    expect(created.status).toBe(201);
    const other = (await created.json()) as { id: string };
    const res = await scanWith(admin, rows[0]!, other.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: string; performance: { id: string; startsAt: string } };
    expect(body.result).toBe("wrong_performance");
    expect(body.performance.id).toBe(performanceId);
    expect(body.performance.startsAt).toMatch(/^2027-03-14T/);
  });

  it("answers cancelled for a cancelled ticket", async () => {
    const { sale, rows } = await sellSeats();
    await cancelOrder(sale.id, { ticketIds: [rows[0]!.id] }, SYSTEM_ACTOR);
    const res = await scanWith(admin, rows[0]!);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: "cancelled", ticketStatus: "cancelled", counts: { valid: 1, checkedIn: 0 } });
  });

  it("answers 404 performance_not_found for an unknown performance, 400 without qr or code", async () => {
    const { rows } = await sellSeats();
    const res = await scanWith(admin, rows[0]!, randomUUID());
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "performance_not_found" });
    const noCode = await postScan(admin, { performanceId, scannedAt: SCANNED_AT });
    expect(noCode.status).toBe(400);
    expect(await noCode.json()).toMatchObject({ code: "invalid_request" });
  });

  it("rate-limits one staff member at 300 scans a minute, and only that member", async () => {
    const scanner = await signInAs("scanner");
    await sellSeats();
    for (let i = 0; i < STAFF_LIMITS.scan.limit; i++) {
      const res = await postScan(scanner, { qr: "junk", performanceId, scannedAt: SCANNED_AT });
      expect(res.status).toBe(200);
    }
    const refused = await postScan(scanner, { qr: "junk", performanceId, scannedAt: SCANNED_AT });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "too_many_requests" });
    // Another staff member is not affected.
    expect((await postScan(admin, { qr: "junk", performanceId, scannedAt: SCANNED_AT })).status).toBe(200);
  });
});

describe("GET /scan/performances/{id}/search", () => {
  it("finds tickets by attendee name, order number and code, with status and check-in", async () => {
    const { sale, rows } = await sellSeats();
    await scanWith(admin, rows[0]!);

    const byName = await search(admin, "peeters");
    expect(byName.status).toBe(200);
    const hits = (await byName.json()) as {
      ticketId: string;
      code: string;
      orderNumber: string;
      attendeeName: string;
      status: string;
      checkedInAt: string | null;
    }[];
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      ticketId: rows[0]!.id,
      code: rows[0]!.code,
      orderNumber: sale.number,
      attendeeName: "Jan Peeters",
      status: "valid",
      checkedInAt: SCANNED_AT,
    });
    expect(hits[1]!.checkedInAt).toBeNull();

    const byNumber = (await search(admin, sale.number)).json();
    expect(await byNumber).toHaveLength(2);
    const byCode = (await search(admin, rows[1]!.code.slice(0, 10))).json();
    expect(await byCode).toHaveLength(1);
    expect((await search(admin, "zzz")).status).toBe(200);
    expect(await (await search(admin, "zzz")).json()).toHaveLength(0);
  });

  it("gives every ticket of a whole order number, for the group at the door", async () => {
    const { sale } = await sellSeats(2);
    const [line] = await db().select().from(orderLine).where(eq(orderLine.orderId, sale.id)).limit(1);
    const [one] = await db().select().from(ticket).where(eq(ticket.orderLineId, line!.id));
    const { id: _id, code: _code, seatId: _seat, ...rest } = one!;
    await db()
      .insert(ticket)
      .values(Array.from({ length: 28 }, (_, i) => ({ ...rest, code: `group-${i}` })));
    expect(await (await search(admin, sale.number)).json()).toHaveLength(30);
    expect(await (await search(admin, "peeters")).json()).toHaveLength(20);
  });

  it("answers 404 for an unknown performance and 400 without q", async () => {
    const res = await search(admin, "jan", randomUUID());
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "performance_not_found" });
    expect((await apiCall(api, "GET", `/scan/performances/${performanceId}/search`, { cookie: admin })).status).toBe(400);
  });
});
