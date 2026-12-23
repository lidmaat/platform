import "@/api/app";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, type Tx } from "@/db";
import { order, performance, performanceSeat, seat } from "@/db/schema";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { cancelOrder, checkout, expireCarts, holdSeats, sellAtBoxOffice } from "./index";

// Two transactions that lock the same rows the other way round end in a deadlock: one of them fails for a person who did
// nothing wrong. Each test holds a lock itself, starts the real thing, and then takes the next lock as the other side would.

const system = { type: "system" as const, userId: null, name: null, ip: null };
const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null };
let performanceId: string;
let ticketTypeId: string;
let keys: string[];

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  ({ performanceId } = await publishedRowEvent(await signInAs("admin"), [{ name: { nl: "Gratis" }, pricing: "free" }]));
  ticketTypeId = (await db().query.ticketType.findFirst())!.id;
  keys = await seatKeysOf(performanceId);
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 300));
const lockSeat = (tx: Tx, key: string) =>
  tx
    .select({ id: performanceSeat.seatId })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(and(eq(performanceSeat.performanceId, performanceId), eq(seat.seatKey, key)))
    .for("update", { of: [performanceSeat] });

/** While `first` is locked, `run` starts and waits for it; then `next` must still be free. */
async function whileLocked(first: (tx: Tx) => Promise<unknown>, run: () => Promise<unknown>, next: (tx: Tx) => Promise<unknown>) {
  let running!: Promise<unknown>;
  await db().transaction(async (tx) => {
    await first(tx);
    running = run();
    running.catch(() => {});
    await pause();
    await tx.execute(sql`set local lock_timeout = '2s'`);
    await next(tx);
  });
  return running;
}

describe("selling at the box office next to a buyer", () => {
  it("does not keep a buyer who has the seats from writing down their order", async () => {
    // Every order line and ticket points at its performance: writing one takes a key share lock on it.
    await whileLocked(
      (tx) => lockSeat(tx, keys[1]!),
      () =>
        sellAtBoxOffice(
          {
            performanceId,
            seats: [{ seatKey: keys[0]!, ticketTypeId }],
            places: [],
            buyer,
            locale: "nl",
            payment: "cash",
            allowSingles: true,
          },
          system,
        ),
      (tx) => tx.select({ id: performance.id }).from(performance).where(eq(performance.id, performanceId)).for("key share"),
    );
    expect(await db().select({ status: order.status }).from(order)).toEqual([{ status: "confirmed" }]);
  });
});

describe("giving seats back", () => {
  /** A basket whose seats were written in the opposite order of their ids, and those seats in the order of their ids. */
  async function basket(now: Date) {
    const byId = await db()
      .select({ key: seat.seatKey })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(eq(performanceSeat.performanceId, performanceId))
      .orderBy(asc(performanceSeat.seatId));
    const [low, high] = byId.map((s) => s.key) as [string, string];
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [high], allowSingles: true }, now);
    await holdSeats({ token: cart.token!, performanceId, seatKeys: [low], allowSingles: true }, now);
    return { token: cart.token!, low, high };
  }

  it("takes the seats in the order a buyer does when baskets run out", async () => {
    const { low, high } = await basket(new Date(Date.now() - 3600_000));
    const ended = await whileLocked(
      (tx) => lockSeat(tx, low),
      () => expireCarts(),
      (tx) => lockSeat(tx, high),
    );
    expect(ended).toBe(1);
  });

  it("takes the seats in the order a buyer does when an order is cancelled", async () => {
    const { token, low, high } = await basket(new Date());
    await checkout({ token, buyer, locale: "nl", choices: [] });
    const [row] = await db().select().from(order);
    await whileLocked(
      (tx) => lockSeat(tx, low),
      () => cancelOrder(row!.id, {}, system),
      (tx) => lockSeat(tx, high),
    );
    expect(await db().select({ status: order.status }).from(order)).toEqual([{ status: "cancelled" }]);
  });

  it("takes the seats in the order a buyer does when a free order is placed", async () => {
    const { token, low, high } = await basket(new Date());
    await whileLocked(
      (tx) => lockSeat(tx, low),
      () => checkout({ token, buyer, locale: "nl", choices: [] }),
      (tx) => lockSeat(tx, high),
    );
    expect(await db().select({ status: order.status }).from(order)).toEqual([{ status: "confirmed" }]);
  });
});

describe("a performance cancelled at the same moment", () => {
  const cancelling = (tx: Tx) => tx.update(performance).set({ status: "cancelled" }).where(eq(performance.id, performanceId));

  it("takes no order from a buyer", async () => {
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!] });
    const placed = whileLocked(
      cancelling,
      () => checkout({ token: cart.token!, buyer, locale: "nl", choices: [] }),
      async () => {},
    );
    await expect(placed).rejects.toMatchObject({ code: "performance_not_on_sale" });
  });

  it("takes no order at the box office", async () => {
    const input = {
      performanceId,
      seats: [{ seatKey: keys[0]!, ticketTypeId }],
      places: [],
      buyer,
      locale: "nl" as const,
      payment: "cash" as const,
    };
    await expect(
      whileLocked(
        cancelling,
        () => sellAtBoxOffice(input, system),
        async () => {},
      ),
    ).rejects.toMatchObject({
      code: "performance_not_on_sale",
    });
  });
});
