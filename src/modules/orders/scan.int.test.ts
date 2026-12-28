// The API first: it teaches zod about OpenAPI before any schema is made (as in the other integration tests).
import { createApi } from "@/api/app";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { orderRoom, performanceRoom } from "@/core/security/realtime-rooms";
import { db, one, pool } from "@/db";
import { checkIn, orderLine, performance, seat, ticket, user } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { stopRealtime, subscribe, type Subscriber } from "@/modules/realtime/hub";
import { cancelOrder, getHall, scanQr, sellAtBoxOffice, ticketQr } from "@/modules/orders";
import { stopQueue } from "@/server/queue";
import { apiCall, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";

// Scanning at the door (design doc 12 M5.1): every result path of scanQr against a real database, including
// two scans at once and the message the public performance room gets.

const api = createApi();
let admin: string;
let userId: string;
let eventId: string;
let performanceId: string;
let typeIds: string[];

beforeEach(async () => {
  // A listener left open by the test before would also hear the sale that sets up this one.
  await stopRealtime();
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  userId = one(await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat"))).id;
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
    .select({
      id: ticket.id,
      code: ticket.code,
      seatId: ticket.seatId,
      seatKey: seat.seatKey,
      status: ticket.status,
      firstCheckedInAt: ticket.firstCheckedInAt,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(eq(orderLine.orderId, sale.id))
    .orderBy(asc(ticket.id));
  return { sale, rows };
}

const checkIns = () => db().select().from(checkIn).orderBy(asc(checkIn.scannedAt), asc(checkIn.id));
const ticketRow = (id: string) =>
  db()
    .select()
    .from(ticket)
    .where(eq(ticket.id, id))
    .then((r) => r[0]!);
const scan = (t: { code: string }, scannedAt: Date, perfId = performanceId) =>
  scanQr({ qr: ticketQr(t.code), userId, scannedAt, performanceId: perfId }, serverTimeAfter(scannedAt));
/** The server's clock a moment after the device scanned: the device time is kept (scanTime). */
const serverTimeAfter = (scannedAt: Date) => new Date(scannedAt.getTime() + 1000);

describe("scanQr", () => {
  it("ok: stores the row, sets first_checked_in_at, and answers with the ticket and the counts", async () => {
    const { sale, rows } = await sellSeats();
    const t = rows[0]!;
    const scannedAt = new Date("2026-03-14T19:45:00.000Z");
    const res = await scan(t, scannedAt);
    expect(res.result).toBe("ok");
    if (res.result !== "ok") return;
    expect(res.checkedInAt.toISOString()).toBe(scannedAt.toISOString());
    expect(res.ticket).toEqual({
      ticketId: t.id,
      orderNumber: sale.number,
      attendeeName: "Jan Peeters",
      ticketTypeName: { nl: "Volwassene" },
      seat: { groupKind: "row", groupLabel: "A", label: t.seatKey!.slice(1) },
      passScan: null,
      visits: null,
    });
    expect(res.counts).toEqual({ checkedIn: 1, valid: 2 });

    expect((await ticketRow(t.id)).firstCheckedInAt?.toISOString()).toBe(scannedAt.toISOString());
    const ins = await checkIns();
    expect(ins).toHaveLength(1);
    expect(ins[0]).toMatchObject({ ticketId: t.id, performanceId, userId, scannedAt, result: "ok", direction: "in" });
    expect(ins[0]!.syncedAt).toBeInstanceOf(Date);
    expect(ins[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("accepts a typed code (manual search) as trusted", async () => {
    const { rows } = await sellSeats();
    const res = await scanQr({ code: rows[0]!.code, userId, scannedAt: new Date(), performanceId });
    expect(res.result).toBe("ok");
  });

  it("duplicate: the second scan is stored as duplicate and answers with the first scan's time and scanner", async () => {
    const { rows } = await sellSeats();
    const t = rows[0]!;
    const first = new Date("2026-03-14T19:45:00.000Z");
    const second = new Date("2026-03-14T19:46:00.000Z");
    expect((await scan(t, first)).result).toBe("ok");
    const res = await scan(t, second);
    expect(res.result).toBe("duplicate");
    if (res.result !== "duplicate") return;
    expect(res.firstCheckedIn).toEqual({ at: first, by: "Test admin" });
    expect(res.counts).toEqual({ checkedIn: 1, valid: 2 });

    expect((await checkIns()).map((r) => r.result).sort()).toEqual(["duplicate", "ok"]);
    // The first check-in stands.
    expect((await ticketRow(t.id)).firstCheckedInAt?.toISOString()).toBe(first.toISOString());
  });

  it("two scans at once: exactly one ok and one duplicate", async () => {
    const { rows } = await sellSeats();
    const t = rows[0]!;
    const scannedAt = new Date("2026-03-14T19:45:00.000Z");
    const [a, b] = await Promise.all([scan(t, scannedAt), scan(t, scannedAt)]);
    expect([a.result, b.result].sort()).toEqual(["duplicate", "ok"]);

    const ins = await checkIns();
    expect(ins.filter((r) => r.result === "ok")).toHaveLength(1);
    expect(ins.filter((r) => r.result === "duplicate")).toHaveLength(1);
    expect((await ticketRow(t.id)).firstCheckedInAt?.toISOString()).toBe(scannedAt.toISOString());
    const dup = a.result === "duplicate" ? a : b;
    if (dup.result === "duplicate") expect(dup.firstCheckedIn.at.toISOString()).toBe(scannedAt.toISOString());
  });

  /** Runs `change` in a transaction that commits only once the scan has finished or waits for its locks. */
  async function scanDuring(change: string, params: unknown[], t: { code: string }) {
    const client = await pool().connect();
    try {
      await client.query("begin");
      await client.query(change, params);
      const scanning = scan(t, new Date("2026-03-14T19:45:00.000Z"));
      let done = false;
      void scanning.finally(() => (done = true));
      await vi.waitFor(async () => {
        const { rows } = await client.query("select 1 from pg_stat_activity where wait_event_type = 'Lock' and pid <> pg_backend_pid()");
        expect(done || rows.length > 0).toBe(true);
      });
      await client.query("commit");
      return await scanning;
    } finally {
      client.release();
    }
  }

  it("a cancel that commits during the scan wins: the ticket is not let in", async () => {
    const { rows } = await sellSeats();
    const res = await scanDuring("update ticket set status = 'cancelled' where id = $1", [rows[0]!.id], rows[0]!);
    expect(res.result).toBe("cancelled");
    expect((await ticketRow(rows[0]!.id)).firstCheckedInAt).toBeNull();
  });

  it("a performance cancelled during the scan wins too", async () => {
    const { rows } = await sellSeats();
    const res = await scanDuring("update performance set status = 'cancelled' where id = $1", [performanceId], rows[0]!);
    expect(res.result).toBe("cancelled");
  });

  it("invalid: forged or unknown codes are answered invalid and not stored", async () => {
    await sellSeats();
    const scannedAt = new Date();
    for (const qr of ["hello", "v1.forged.badsignature", ticketQr("no-such-code")]) {
      expect((await scanQr({ qr, userId, scannedAt, performanceId })).result).toBe("invalid");
    }
    expect((await scanQr({ code: "no-such-code", userId, scannedAt, performanceId })).result).toBe("invalid");
    expect(await checkIns()).toHaveLength(0);
  });

  it("cancelled: a valid ticket of a cancelled performance does not go in", async () => {
    const { rows } = await sellSeats(1);
    await db().update(performance).set({ status: "cancelled" }).where(eq(performance.id, performanceId));
    const res = await scan(rows[0]!, new Date());
    expect(res).toMatchObject({ result: "cancelled", ticketStatus: "valid" });
    expect((await ticketRow(rows[0]!.id)).firstCheckedInAt).toBeNull();
    expect((await checkIns())[0]).toMatchObject({ result: "cancelled" });
  });

  it("wrong_performance: stored against the ticket's performance, the answer carries its date", async () => {
    const { rows } = await sellSeats();
    const t = rows[0]!;
    const year = new Date().getFullYear() + 1;
    const created = await apiCall(api, "POST", `/events/${eventId}/performances`, {
      cookie: admin,
      body: { startsAt: `${year}-03-15T20:00:00+01:00` },
    });
    expect(created.status).toBe(201);
    const otherId = (await created.json()) as { id: string };

    const res = await scan(t, new Date(), otherId.id);
    expect(res.result).toBe("wrong_performance");
    if (res.result !== "wrong_performance") return;
    expect(res.performance.id).toBe(performanceId);
    const [p] = await db().select().from(performance).where(eq(performance.id, performanceId));
    expect(res.performance.startsAt.toISOString()).toBe(p!.startsAt.toISOString());
    expect(res.performance.eventTitle).toEqual({ nl: expect.stringContaining("Peter Pan") });

    const ins = await checkIns();
    expect(ins).toHaveLength(1);
    expect(ins[0]).toMatchObject({ result: "wrong_performance", ticketId: t.id, performanceId });
    expect((await ticketRow(t.id)).firstCheckedInAt).toBeNull();
  });

  it("cancelled: a cancelled ticket scans as cancelled and changes nothing", async () => {
    const { sale, rows } = await sellSeats();
    const t = rows[0]!;
    await cancelOrder(sale.id, { ticketIds: [t.id] }, SYSTEM_ACTOR);

    const res = await scan(t, new Date());
    expect(res.result).toBe("cancelled");
    if (res.result !== "cancelled") return;
    expect(res.ticketStatus).toBe("cancelled");
    expect(res.counts).toEqual({ checkedIn: 0, valid: 1 });

    const ins = await checkIns();
    expect(ins).toHaveLength(1);
    expect(ins[0]).toMatchObject({ result: "cancelled", ticketId: t.id, performanceId });
    expect((await ticketRow(t.id)).firstCheckedInAt).toBeNull();
  });

  it("uses the server's time when the device clock is off, for the ticket and the stored scan", async () => {
    const { rows } = await sellSeats();
    const now = new Date("2026-03-14T19:45:00.000Z");
    // A phone that thinks it is 2099.
    const res = await scanQr({ qr: ticketQr(rows[0]!.code), userId, scannedAt: new Date("2099-01-01T00:00:00.000Z"), performanceId }, now);
    expect(res.result).toBe("ok");
    if (res.result !== "ok") return;
    expect(res.checkedInAt).toEqual(now);
    expect((await ticketRow(rows[0]!.id)).firstCheckedInAt).toEqual(now);
    expect(await checkIns()).toMatchObject([{ scannedAt: now, result: "ok" }]);
  });

  it("refuses an unknown chosen performance", async () => {
    const { rows } = await sellSeats();
    await expect(scan(rows[0]!, new Date(), randomUUID())).rejects.toMatchObject({ code: "performance_not_found" });
  });

  it("tells the buyer's open order page about an ok scan, not about a duplicate", async () => {
    const { sale, rows } = await sellSeats();
    const sub = { message: vi.fn(), resync: vi.fn() } satisfies Subscriber;
    const stop = await subscribe(orderRoom(sale.id), sub);
    try {
      expect((await scan(rows[0]!, new Date("2026-03-14T19:45:00.000Z"))).result).toBe("ok");
      expect((await scan(rows[0]!, new Date("2026-03-14T19:46:00.000Z"))).result).toBe("duplicate");
      expect((await scan(rows[1]!, new Date("2026-03-14T19:47:00.000Z"))).result).toBe("ok");
      // Messages come in order: the duplicate between them would have been the second.
      await vi.waitFor(() => expect(sub.message.mock.calls.length).toBeGreaterThanOrEqual(2));
      expect(sub.message.mock.calls.map(([data]) => JSON.parse(data as string) as unknown)).toEqual([
        { status: "confirmed" },
        { status: "confirmed" },
      ]);
    } finally {
      stop();
    }
  });

  it("publishes only ids and the time to the performance room on ok, and the hall row flips (design doc 12 M5.4)", async () => {
    const { rows } = await sellSeats();
    const t = rows[0]!;
    const sub = { message: vi.fn(), resync: vi.fn() } satisfies Subscriber;
    const stop = await subscribe(performanceRoom(performanceId), sub);
    try {
      const scannedAt = new Date("2026-03-14T19:45:00.000Z");
      expect((await scan(t, scannedAt)).result).toBe("ok");
      // The room is followed by buyers too: the message holds ids and a time only, no personal data.
      await vi.waitFor(() => expect(sub.message).toHaveBeenCalledTimes(1));
      const payload = JSON.parse(sub.message.mock.calls[0]![0] as string) as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual(["checkedInAt", "seatId", "ticketId"]);
      expect(payload).toEqual({ seatId: t.seatId, ticketId: t.id, checkedInAt: scannedAt.toISOString() });
      // What the hall's refetch reads after that message: the row is checked in server-side.
      const hall = await getHall(performanceId);
      expect(hall!.tickets.find((x) => x.id === t.id)!.checkedInAt?.toISOString()).toBe(scannedAt.toISOString());
      expect(hall!.counts.checkedIn).toBe(1);
    } finally {
      stop();
    }
  });
});
