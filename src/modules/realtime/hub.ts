import { sql } from "drizzle-orm";
import { Client } from "pg";
import { mergeLiveMessages } from "@/core/live-seats";
import { CONNECT_TIMEOUT_MS, db, type Reader } from "@/db";
import { env } from "@/env";
import { logger } from "@/server/logger";
import { processState } from "@/server/process-state";

/**
 * Live updates to browsers (seat map, order status) — design doc 02 §2.5.
 *
 * Writers call `publish(room, payload, tx)` inside their transaction; Postgres sends the
 * NOTIFY only when it commits, to every app process, and each process forwards it to the
 * Server-Sent Events streams of that room (src/api/routes/realtime.ts). The database stays
 * the source of truth: clients that may have missed a message reload state over plain HTTP.
 */
const CHANNEL = "lidmaat_realtime";

// Waits between attempts to listen again after the connection dropped: 1 s, doubling to 30 s.
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/**
 * Messages to one room within this time go out together: when a sale opens, hundreds of holds a second
 * would otherwise each be an event on every open stream (scripts/load). Seat changes are merged into one
 * message (mergeLiveMessages); the wait is short next to how fast anyone clicks.
 */
export const BATCH_MS = 100;

export interface Subscriber {
  /** A message published to the room. */
  message(data: string): void;
  /** Listening was interrupted, so messages may have been missed: reload the state. */
  resync(): void;
}

const state = processState("realtime", () => ({
  /** Open streams per room. */
  subscribers: new Map<string, Set<Subscriber>>(),
  /** Its own connection, not one from the pool: it stays checked out for as long as we listen. */
  listener: undefined as Client | undefined,
  listening: undefined as Promise<void> | undefined,
  retry: undefined as NodeJS.Timeout | undefined,
  retryMs: RETRY_FIRST_MS,
  /** Set while the connection is gone and a new attempt is planned. */
  interrupted: false,
  /** Messages per room waiting for their batch to go out. */
  pending: new Map<string, string[]>(),
}));
const { subscribers } = state;

function deliver(room: string, data: string) {
  if (!subscribers.has(room)) return;
  const batch = state.pending.get(room);
  if (batch) return void batch.push(data);
  state.pending.set(room, [data]);
  setTimeout(() => {
    const messages = state.pending.get(room) ?? [];
    state.pending.delete(room);
    for (const message of mergeLiveMessages(messages)) for (const subscriber of subscribers.get(room) ?? []) subscriber.message(message);
  }, BATCH_MS);
}

/**
 * Sends every message published to `room` (from any app process) to `subscriber` until the
 * returned function is called. Starts listening to Postgres on first use; when Postgres is
 * not reachable, the subscription still counts and gets `resync()` once it is back.
 */
export async function subscribe(room: string, subscriber: Subscriber): Promise<() => void> {
  let set = subscribers.get(room);
  if (!set) subscribers.set(room, (set = new Set()));
  set.add(subscriber);
  await startRealtime().catch(() => {});
  return () => {
    set.delete(subscriber);
    if (set.size === 0 && subscribers.get(room) === set) subscribers.delete(room);
  };
}

/** Listens to Postgres for this process; once, however often it is called. */
function startRealtime(): Promise<void> {
  state.listening ??= listen().catch((err: unknown) => {
    logger.warn({ err }, "realtime could not listen");
    state.listening = undefined;
    retryLater();
    throw err;
  });
  return state.listening;
}

async function listen(): Promise<void> {
  clearTimeout(state.retry);
  state.retry = undefined;
  // keepAlive: a connection that silently died (network) is noticed too.
  const client = new Client({ connectionString: env().DATABASE_URL, keepAlive: true, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  client.on("notification", (n) => {
    if (n.channel !== CHANNEL || !n.payload) return;
    const sep = n.payload.indexOf("\n");
    if (sep === -1) return;
    deliver(n.payload.slice(0, sep), n.payload.slice(sep + 1));
  });
  // Without an error listener a dropped connection (database restart) would end the process.
  client.on("error", (err) => logger.warn({ err }, "realtime connection failed"));
  client.on("end", () => onConnectionLost(client));
  try {
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
  } catch (err) {
    client.removeAllListeners("end");
    await client.end().catch(() => {});
    throw err;
  }
  state.listener = client;
  state.retryMs = RETRY_FIRST_MS;
  logger.info("realtime ready");
  if (state.interrupted) {
    state.interrupted = false;
    for (const set of subscribers.values()) for (const subscriber of set) subscriber.resync();
  }
}

function onConnectionLost(client: Client) {
  if (state.listener !== client) return;
  logger.warn("realtime connection lost, listening again soon");
  state.listener = undefined;
  state.listening = undefined;
  retryLater();
}

function retryLater() {
  state.interrupted = true;
  if (state.retry) return;
  const wait = state.retryMs;
  state.retryMs = Math.min(state.retryMs * 2, RETRY_MAX_MS);
  state.retry = setTimeout(() => {
    state.retry = undefined;
    // Nobody listening any more: the next subscribe() starts again.
    if (subscribers.size > 0) startRealtime().catch(() => {});
  }, wait);
  state.retry.unref();
}

/** Postgres allows 8000 bytes per NOTIFY; some room for the channel and framing. */
export const MAX_PAYLOAD_BYTES = 7_900;

/**
 * Broadcast to every browser in `room`, across all app processes. Max ~8 KB payload.
 * Pass the transaction that made the change: Postgres sends the message only when it commits,
 * so nobody sees a change that was rolled back.
 */
export async function publish(room: string, payload: unknown, tx: Reader = db()): Promise<void> {
  const message = `${room}\n${JSON.stringify(payload)}`;
  // Postgres refuses a NOTIFY over 8000 bytes and aborts the caller's transaction with it:
  // better to fail here, before the statement, with a message that says what was too big.
  const bytes = Buffer.byteLength(message);
  if (bytes > MAX_PAYLOAD_BYTES) throw new Error(`realtime message for "${room}" is ${bytes} bytes; the limit is ${MAX_PAYLOAD_BYTES}`);
  await tx.execute(sql`select pg_notify(${CHANNEL}, ${message})`);
}

/** Whether this process listens right now (health check). */
export function realtimeStatus(): "ok" | "idle" | "reconnecting" {
  if (state.listener) return "ok";
  return state.interrupted ? "reconnecting" : "idle";
}

export async function stopRealtime(): Promise<void> {
  clearTimeout(state.retry);
  state.retry = undefined;
  state.interrupted = false;
  state.retryMs = RETRY_FIRST_MS;
  const { listener } = state;
  state.listener = undefined;
  state.listening = undefined;
  if (listener) {
    listener.removeAllListeners("end");
    await listener.end().catch(() => {});
  }
}

/** Number of rooms with at least one open stream (tests, diagnostics). */
export const roomStats = () => ({ rooms: subscribers.size });
