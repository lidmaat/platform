import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { createStreamLimiter } from "@/core/security/throttle";
import { env } from "@/env";
import { limitKey } from "@/server/http";
import { processState } from "@/server/process-state";
import { publish, subscribe, resolveRoom } from "@/modules/realtime";
import { ApiError } from "../problem";

// Live updates over Server-Sent Events (design doc 02 §2.5): the browser opens
// GET /realtime/stream?room=…, the server sends what is published to that room (from any
// app process, through Postgres NOTIFY). Changes go through the ordinary API. Who may follow
// which room: src/core/security/realtime-rooms.ts. Described for OpenAPI in ../documented-routes.ts (the demo, for /test
// and not in production, is left out).

const demoOpen = () => env().NODE_ENV !== "production";

/**
 * A comment line every `keepAliveMs`, so proxies do not close a quiet stream. A stream that is open
 * because of who is signed in asks again every `recheckMs`: once the session ends or the role no longer
 * allows the room (taken away, changed), the stream closes. The browser then reconnects and is refused.
 * Changed by the tests only.
 */
export const STREAM_TIMING = { keepAliveMs: 25_000, recheckMs: 60_000 };

/**
 * Events a browser may leave unread before its stream is closed. A stalled connection would
 * otherwise keep every message in memory; closed, the browser reconnects and gets "ready" (reload).
 */
export const MAX_BACKLOG = 64;

// The demo: a small hall whose seats anyone can take or free, kept in memory.
const DEMO_ROOM = "demo";
const DEMO_SEATS = { rows: 3, perRow: 8 };
const demo = processState("realtime.demo", () => ({ taken: new Set<string>() }));
const demoSeat = (key: string) => {
  const match = /^([A-Z])(\d+)$/.exec(key);
  return !!match && match[1]!.charCodeAt(0) - 65 < DEMO_SEATS.rows && Number(match[2]) >= 1 && Number(match[2]) <= DEMO_SEATS.perRow;
};

/** Open streams per client IP and per process. Per IP many: visitors at the door with their tickets open share the hall's wifi. */
export const STREAM_LIMITS = { perClient: 100, total: 5000 };
const streams = processState("realtime.streams", () => createStreamLimiter(STREAM_LIMITS));

export const realtimeRoutes = new Hono()
  .get("/realtime/stream", async (c) => {
    // Hono answers HEAD with this handler and drops the body: nobody would ever close that stream.
    if (c.req.method === "HEAD") return c.body(null, 200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    // The place first: a flood of requests is turned away before it reaches the database.
    const close = streams.open(limitKey(c.req.raw.headers, env().TRUSTED_PROXIES));
    if (!close) throw new ApiError(429, "too_many_streams", "Too many live connections. Close a few pages and try again.");
    const name = c.req.query("room") ?? "";
    const headers = c.req.raw.headers;
    const access = await resolveRoom(name, headers).catch((err: unknown) => {
      close();
      throw err;
    });
    if ("refused" in access) {
      close();
      if (access.refused === "not_signed_in") throw new ApiError(401, "not_signed_in", "Sign in first.");
      if (access.refused === "forbidden") throw new ApiError(403, "missing_permission", "Not allowed to follow this room.");
      throw new ApiError(404, "not_found", "No such room.");
    }
    const { room, bySession } = access;
    /** Whether the session still gives this room; a failing lookup (database away) keeps the stream. */
    const stillAllowed = async () => {
      const again = await resolveRoom(name, headers).catch(() => null);
      return !again || ("room" in again && again.room === room);
    };
    const res = streamSSE(c, async (stream) => {
      // "ready" tells the browser to (re)load the state: on connecting, so nothing published
      // while it was away is missed, and again after listening to Postgres was interrupted.
      let backlog = 0;
      const send = (message: { event?: string; data: string }) => {
        if (stream.aborted) return;
        if (backlog >= MAX_BACKLOG) return stream.abort();
        backlog++;
        void stream
          .writeSSE(message)
          .catch(() => {})
          .finally(() => backlog--);
      };
      const ready = () => send({ event: "ready", data: "" });
      const unsubscribe = await subscribe(room, { message: (data) => send({ data }), resync: ready });
      stream.onAbort(() => {
        unsubscribe();
        close();
      });
      ready();
      let checkedAt = Date.now();
      while (!stream.aborted) {
        await stream.sleep(STREAM_TIMING.keepAliveMs);
        if (stream.aborted) break;
        if (bySession && Date.now() - checkedAt >= STREAM_TIMING.recheckMs) {
          checkedAt = Date.now();
          if (!(await stillAllowed())) {
            stream.abort();
            break;
          }
        }
        await stream.write(": keep-alive\n\n");
      }
      unsubscribe();
      close();
    });
    // no-transform: compression (Next.js) would otherwise hold the events back.
    res.headers.set("Cache-Control", "no-cache, no-transform");
    res.headers.set("X-Accel-Buffering", "no");
    return res;
  })
  .get("/realtime/demo", (c) => {
    if (!demoOpen()) throw new ApiError(404, "not_found", "No such route.");
    return c.json({ ...DEMO_SEATS, taken: [...demo.taken] });
  })
  .post("/realtime/demo/seats/:key", async (c) => {
    const key = c.req.param("key");
    if (!demoOpen() || !demoSeat(key)) throw new ApiError(404, "not_found", "No such seat.");
    if (demo.taken.has(key)) demo.taken.delete(key);
    else demo.taken.add(key);
    const taken = demo.taken.has(key);
    await publish(DEMO_ROOM, { seat: key, taken });
    return c.json({ seat: key, taken });
  });
