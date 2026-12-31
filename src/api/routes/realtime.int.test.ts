import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stopQueue } from "@/server/queue";
import { publish, roomStats, stopRealtime } from "@/modules/realtime/hub";
import { createApi } from "../app";
import { MAX_BACKLOG, STREAM_LIMITS, STREAM_TIMING } from "./realtime";
import { eq } from "drizzle-orm";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { db } from "@/db";
import { event, performance, staff, user } from "@/db/schema";
import { apiCall, resetDatabase, roleIdOf, seedOrg, signInAs, withEnv } from "@test/helpers";

describe("realtime demo", () => {
  const api = createApi();
  const url = (path: string) => `http://localhost:3000/api/v1${path}`;

  afterAll(async () => {
    await stopRealtime();
    await stopQueue();
  });

  /** Reads the event stream until `until` matches what came in, or fails after 3 s. */
  async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, until: RegExp): Promise<string> {
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 3000;
    while (!until.test(text)) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no ${until} in: ${text}`)), deadline - Date.now())),
      ]);
      if (chunk.done) throw new Error(`stream ended: ${text}`);
      text += decoder.decode(chunk.value);
    }
    return text;
  }

  describe("GET /realtime/stream", () => {
    it("streams what is published to the room, from the first event on", async () => {
      const res = await api.request(url("/realtime/stream?room=demo"));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/event-stream");
      expect(res.headers.get("cache-control")).toContain("no-transform");
      const reader = res.body!.getReader();
      await readUntil(reader, /event: ready/);

      const toggle = await api.request(url("/realtime/demo/seats/B3"), { method: "POST" });
      expect(await toggle.json()).toEqual({ seat: "B3", taken: true });
      expect(await readUntil(reader, /data: /)).toContain(`data: {"seat":"B3","taken":true}`);
      expect((await (await api.request(url("/realtime/demo"))).json()).taken).toEqual(["B3"]);

      // Closing the stream ends the subscription.
      await reader.cancel();
      await vi.waitFor(() => expect(roomStats().rooms).toBe(0));
    });

    it("closes a stream the browser stopped reading, instead of keeping its messages", async () => {
      const res = await api.request(url("/realtime/stream?room=demo"));
      const reader = res.body!.getReader();
      await readUntil(reader, /event: ready/);
      expect(roomStats().rooms).toBe(1);

      // Nothing is read any more: the messages pile up until there are too many.
      await Promise.all(Array.from({ length: MAX_BACKLOG + 5 }, (_, i) => publish("demo", { seat: `A${i}`, taken: true })));
      await vi.waitFor(() => expect(roomStats().rooms).toBe(0));
      await reader.cancel();
    });

    it("answers HEAD without opening a stream that nobody would close", async () => {
      const head = () => api.request(url("/realtime/stream?room=demo"), { method: "HEAD", headers: { "x-forwarded-for": "203.0.113.9" } });
      for (let i = 0; i <= STREAM_LIMITS.perClient; i++) expect((await head()).status).toBe(200);
      expect(roomStats().rooms).toBe(0);
    });

    it("limits the open streams per client", async () => {
      const open = async (ip: string) => api.request(url("/realtime/stream?room=demo"), { headers: { "x-forwarded-for": ip } });
      const streams = await Promise.all(Array.from({ length: STREAM_LIMITS.perClient }, () => open("203.0.113.7")));
      expect(streams.every((res) => res.status === 200)).toBe(true);

      const refused = await open("203.0.113.7");
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "too_many_streams" });
      const other = await open("203.0.113.8");
      expect(other.status).toBe(200);

      // Closing one gives its place back.
      await streams[0]!.body!.cancel();
      await vi.waitFor(async () => {
        const again = await open("203.0.113.7");
        expect(again.status).toBe(200);
        streams[0] = again;
      });
      await Promise.all([...streams, other].map((res) => res.body!.cancel()));
    });

    it("knows no other rooms, nor seats outside the demo hall", async () => {
      expect((await api.request(url("/realtime/stream?room=performance:1"))).status).toBe(404);
      expect((await api.request(url("/realtime/demo/seats/Z99"), { method: "POST" })).status).toBe(404);
    });
  });
});

describe("realtime rooms", () => {
  // Who may follow which room (src/core/security/realtime-rooms.ts), through the API.

  const api = createApi();
  const ORIGIN = "http://localhost:3000";
  const nextYear = `${new Date().getFullYear() + 1}-03-14T20:00:00+01:00`;

  let admin: string;
  let room: string;
  let performanceId: string;
  beforeEach(async () => {
    await resetDatabase();
    await seedOrg();
    admin = await signInAs("admin");
    const post = (path: string, body: object) =>
      api.request(`${ORIGIN}/api/v1${path}`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: admin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const { id: eventId } = (await (await post("/events", { title: { nl: "Peter Pan" } })).json()) as { id: string };
    ({ id: performanceId } = (await (await post(`/events/${eventId}/performances`, { startsAt: nextYear, capacity: 50 })).json()) as {
      id: string;
    });
    const [row] = await db()
      .select({ eventSlug: event.slug, performanceSlug: performance.slug })
      .from(performance)
      .innerJoin(event, eq(event.id, performance.eventId))
      .where(eq(performance.id, performanceId));
    room = `performance:${row!.eventSlug}/${row!.performanceSlug}`;
  });
  afterAll(stopRealtime);

  const open = (name: string, cookie?: string) =>
    api.request(`${ORIGIN}/api/v1/realtime/stream?room=${encodeURIComponent(name)}`, { headers: cookie ? { cookie } : {} });
  const setEvent = (values: Partial<typeof event.$inferInsert>) => db().update(event).set(values);

  /** Opens the stream, waits for the published message, closes it again. */
  async function receives(res: Response): Promise<boolean> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: ready")) text += decoder.decode((await reader.read()).value);
    await publish(performanceRoom(performanceId), { seat: "A1" });
    while (!text.includes("data: {")) text += decoder.decode((await reader.read()).value);
    await reader.cancel();
    return text.includes(`data: {"seat":"A1"}`);
  }

  describe("performance rooms", () => {
    it("are open to buyers once the event is published, under its slugs", async () => {
      expect((await open(room)).status).toBe(404);
      await setEvent({ status: "published" });
      const res = await open(room);
      expect(res.status).toBe(200);
      expect(await receives(res)).toBe(true);
    });

    it("stay closed to buyers for private events and cancelled performances", async () => {
      await setEvent({ status: "published", visibility: "private" });
      expect((await open(room)).status).toBe(404);
      await setEvent({ visibility: "public" });
      await db().update(performance).set({ status: "cancelled" });
      expect((await open(room)).status).toBe(404);
    });

    it("are open to staff with the live seating overview, drafts too", async () => {
      const res = await open(room, admin);
      expect(res.status).toBe(200);
      await res.body!.cancel();
      const scanner = await signInAs("scanner");
      expect((await open(room, scanner)).status).toBe(404);
    });

    it("are never found by id", async () => {
      await setEvent({ status: "published" });
      expect((await open(`performance:${performanceId}`)).status).toBe(404);
      expect((await open(performanceRoom(performanceId))).status).toBe(404);
    });

    it("carry a scan's check-in to buyers as ids and a time only — no personal data (design doc 12 M5.4)", async () => {
      await setEvent({ status: "published" });
      const res = await open(room); // no session: a buyer on the seat map
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (!text.includes("event: ready")) text += decoder.decode((await reader.read()).value);
      await publish(performanceRoom(performanceId), { seatId: "seat-1", ticketId: "ticket-1", checkedInAt: "2026-03-14T19:45:00.000Z" });
      while (!text.includes("data: {")) text += decoder.decode((await reader.read()).value);
      await reader.cancel();
      const line = text.split("\n").find((l) => l.startsWith("data: {"))!;
      const payload = JSON.parse(line.slice("data: ".length)) as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual(["checkedInAt", "seatId", "ticketId"]);
      expect(payload).toEqual({ seatId: "seat-1", ticketId: "ticket-1", checkedInAt: "2026-03-14T19:45:00.000Z" });
    });
  });

  describe("admin rooms", () => {
    it("need a session with the permission", async () => {
      expect((await open("admin:orders")).status).toBe(401);
      expect((await open("admin:orders", await signInAs("scanner"))).status).toBe(403);
      const res = await open("admin:orders", admin);
      expect(res.status).toBe(200);
      await res.body!.cancel();
    });

    it("close once the role no longer allows them, and stay open while it does", async () => {
      const timing = { ...STREAM_TIMING };
      Object.assign(STREAM_TIMING, { keepAliveMs: 20, recheckMs: 0 });
      try {
        const res = await open("admin:orders", admin);
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let text = "";
        // Several rounds of asking again, with the role unchanged: still open.
        while ((text.match(/keep-alive/g) ?? []).length < 3) text += decoder.decode((await reader.read()).value);

        const [own] = await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat"));
        await db()
          .update(staff)
          .set({ roleId: await roleIdOf("scanner") })
          .where(eq(staff.userId, own!.id));
        await vi.waitFor(async () => expect((await reader.read()).done).toBe(true), { timeout: 3000 });
        expect((await open("admin:orders", admin)).status).toBe(403);
      } finally {
        Object.assign(STREAM_TIMING, timing);
      }
    });
  });
});

describe("realtime demo in production", () => {
  // The demo stream and the /test page do not exist in production.

  // Required in production (src/env.ts); never used here.
  const PRODUCTION = { NODE_ENV: "production", SMTP_URL: "smtp://localhost:2525", MAIL_FROM: "test@lidmaat.test" };

  describe("realtime demo in production", () => {
    it("is not there", () =>
      withEnv(PRODUCTION, async () => {
        const api = createApi();
        for (const path of ["/realtime/stream?room=demo", "/realtime/demo"]) {
          expect((await apiCall(api, "GET", path)).status, path).toBe(404);
        }
        expect((await apiCall(api, "POST", "/realtime/demo/seats/A1")).status).toBe(404);
      }));
  });
});
