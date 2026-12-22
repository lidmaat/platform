import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { publish, realtimeStatus, roomStats, type Subscriber, stopRealtime, subscribe } from "./hub";

afterAll(stopRealtime);

const subscriber = () => ({ message: vi.fn(), resync: vi.fn() }) satisfies Subscriber;

/** Publishes to a witness room and waits for it: NOTIFY keeps the order, so everything before has been handled. */
async function settle() {
  const witness = subscriber();
  const stop = await subscribe("witness", witness);
  await publish("witness", {});
  await vi.waitFor(() => expect(witness.message).toHaveBeenCalled());
  stop();
}

describe("realtime hub", () => {
  it("delivers messages to the subscribers of the room only", async () => {
    const inRoom = subscriber();
    const elsewhere = subscriber();
    const stopA = await subscribe("performance:1", inRoom);
    const stopB = await subscribe("performance:2", elsewhere);
    await publish("performance:1", { seat: "F12" });
    await vi.waitFor(() => expect(inRoom.message).toHaveBeenCalledWith(JSON.stringify({ seat: "F12" })));
    expect(elsewhere.message).not.toHaveBeenCalled();
    expect(realtimeStatus()).toBe("ok");
    stopA();
    stopB();
  });

  it("stops delivering and forgets empty rooms after unsubscribing", async () => {
    const before = roomStats().rooms;
    const gone = subscriber();
    const stop = await subscribe("performance:3", gone);
    expect(roomStats().rooms).toBe(before + 1);
    stop();
    expect(roomStats().rooms).toBe(before);
    await publish("performance:3", { seat: "A1" });
    await settle();
    expect(gone.message).not.toHaveBeenCalled();
  });

  it("sends a message published in a transaction only when it commits", async () => {
    const watcher = subscriber();
    const stop = await subscribe("performance:4", watcher);
    await db()
      .transaction(async (tx) => {
        await publish("performance:4", { seat: "rolled back" }, tx);
        tx.rollback();
      })
      .catch(() => {});
    await db().transaction(async (tx) => {
      await publish("performance:4", { seat: "B2" }, tx);
      await settle();
      // Still inside the transaction: nothing sent yet.
      expect(watcher.message).not.toHaveBeenCalled();
    });
    await vi.waitFor(() => expect(watcher.message).toHaveBeenCalledWith(JSON.stringify({ seat: "B2" })));
    expect(watcher.message).toHaveBeenCalledTimes(1);
    stop();
  });

  it("refuses a message Postgres would not send, before it aborts the transaction", async () => {
    await db().transaction(async (tx) => {
      await expect(publish("performance:6", { text: "x".repeat(8000) }, tx)).rejects.toThrow(
        /realtime message for "performance:6" is \d+ bytes/,
      );
      // The transaction is still usable.
      await expect(tx.execute(sql`select 1`)).resolves.toBeDefined();
    });
    // Just under the limit goes through (multi-byte characters count as bytes).
    await publish("performance:6", { text: "é".repeat(3800) });
  });

  it("listens again after the connection dropped, and asks subscribers to reload", async () => {
    const watcher = subscriber();
    const stop = await subscribe("performance:5", watcher);
    // What a database restart does to the listening connection.
    await db().execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where query = 'LISTEN lidmaat_realtime'`);
    await vi.waitFor(() => expect(realtimeStatus()).toBe("reconnecting"));
    await vi.waitFor(() => expect(watcher.resync).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(realtimeStatus()).toBe("ok");
    await publish("performance:5", { seat: "C3" });
    await vi.waitFor(() => expect(watcher.message).toHaveBeenCalledWith(JSON.stringify({ seat: "C3" })));
    stop();
  });
});
