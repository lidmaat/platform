import "@/api/app";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { emailLog, order, payment, webhookEvent } from "@/db/schema";
import { pruneWebhookEvents, simulateTestOutcome, startPayment } from "@/modules/payments";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { cancelOrder, checkout, expireCarts, holdSeats, pruneOldOrders } from "./index";

// What never became a sale is not kept for ever (AVG: storage limitation).

const DAY = 24 * 3600_000;
const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null };
let performanceId: string;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  ({ performanceId } = await publishedRowEvent(await signInAs("admin")));
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

async function hold(offset: number, now: Date) {
  const keys = await seatKeysOf(performanceId);
  return holdSeats({ token: null, performanceId, seatKeys: [keys[offset]!] }, now);
}

describe("pruneOldOrders", () => {
  it("removes old baskets, clears unpaid orders, and keeps sales and money that came in", async () => {
    const now = new Date();
    // A basket that ran out before checkout.
    await hold(0, now);
    // An order that was never paid.
    const unpaid = await hold(1, now);
    await checkout({ token: unpaid.token!, buyer, locale: "nl", choices: [] }, now);
    // An order whose payment came in after it ran out: someone pays it back, so its buyer stays.
    const late = await hold(2, now);
    await checkout({ token: late.token!, buyer: { ...buyer, email: "late@example.com" }, locale: "nl", choices: [] }, now);
    await startPayment(late.token!, (t) => `/t/${t}`, now);
    // A sale.
    const sold = await hold(3, now);
    await checkout({ token: sold.token!, buyer: { ...buyer, email: "sold@example.com" }, locale: "nl", choices: [] }, now);
    await startPayment(sold.token!, (t) => `/t/${t}`, now);
    const payments = await db().select().from(payment).orderBy(payment.createdAt);
    await simulateTestOutcome(payments[1]!.providerPaymentId!, "paid");

    // Everything not paid runs out; then the late payment comes in.
    const later = new Date(now.getTime() + 3600_000);
    while ((await expireCarts(later)) > 0);
    await simulateTestOutcome(payments[0]!.providerPaymentId!, "paid");

    // Too early: nothing happens.
    expect(await pruneOldOrders(new Date(now.getTime() + 10 * DAY))).toEqual({ removed: 0, anonymised: 0 });

    expect(await pruneOldOrders(new Date(now.getTime() + 100 * DAY))).toEqual({ removed: 1, anonymised: 1 });
    const rows = await db().select().from(order).orderBy(order.createdAt);
    expect(rows.map((r) => [r.status, r.buyerEmail])).toEqual([
      ["expired", null],
      ["expired", "late@example.com"],
      ["confirmed", "sold@example.com"],
    ]);
    expect(rows[0]).toMatchObject({ buyerFirstName: null, buyerLastName: null, accessTokenSealed: null });
    expect(rows[0]!.number).not.toBeNull();

    // A second run changes nothing.
    expect(await pruneOldOrders(new Date(now.getTime() + 100 * DAY))).toEqual({ removed: 0, anonymised: 0 });
  });
});

describe("pruneOldOrders: cancelled orders", () => {
  const place = async (offset: number, email: string, now: Date) => {
    const cart = await hold(offset, now);
    await checkout({ token: cart.token!, buyer: { ...buyer, email }, locale: "nl", choices: [] }, now);
    return cart.token!;
  };

  it("clears the ones that were never confirmed nor paid, and keeps the sales", async () => {
    const now = new Date();
    const actor = { type: "system" as const, userId: null, name: null, ip: null };
    await place(0, "unpaid@example.com", now);
    const sold = await place(1, "sold@example.com", now);
    await startPayment(sold, (t) => `/t/${t}`, now);
    const [paid] = await db().select().from(payment);
    await simulateTestOutcome(paid!.providerPaymentId!, "paid");
    for (const { id } of await db().select({ id: order.id }).from(order)) await cancelOrder(id, {}, actor, now);

    expect(await pruneOldOrders(new Date(now.getTime() + 80 * DAY))).toEqual({ removed: 0, anonymised: 0 });
    expect(await pruneOldOrders(new Date(now.getTime() + 100 * DAY))).toEqual({ removed: 0, anonymised: 1 });
    const rows = await db().select().from(order).orderBy(order.createdAt);
    expect(rows.map((r) => [r.status, r.buyerEmail])).toEqual([
      ["cancelled", null],
      ["cancelled", "sold@example.com"],
    ]);
    // The mail log held the address too.
    const mailed = (await db().select().from(emailLog)).map((m) => m.toEmail);
    expect(mailed).toContain("sold@example.com");
    expect(mailed).not.toContain("unpaid@example.com");
  });
});

describe("pruneWebhookEvents", () => {
  it("removes processed messages older than the retention, and keeps unprocessed ones", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 100 * DAY);
    await db()
      .insert(webhookEvent)
      .values([
        { provider: "test", externalId: "old-done", payload: {}, receivedAt: old, processedAt: old },
        { provider: "test", externalId: "old-open", payload: {}, receivedAt: old },
        { provider: "test", externalId: "new-done", payload: {}, receivedAt: now, processedAt: now },
      ]);
    expect(await pruneWebhookEvents(now)).toBe(1);
    expect((await db().select().from(webhookEvent)).map((e) => e.externalId).sort()).toEqual(["new-done", "old-open"]);
  });
});
