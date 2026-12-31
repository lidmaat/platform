// The API first: it teaches zod about OpenAPI before any schema is made (as in the other integration tests).
import "@/api/app";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PAYMENT_GRACE_MS } from "@/core/payments";
import { db } from "@/db";
import { emailLog, order, orderLine, payment, performanceSeat, seat, ticket, webhookEvent } from "@/db/schema";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { updatePerformance } from "@/modules/events";
import { cancelOrder, checkout, expireCarts, findOrder, holdSeats } from "@/modules/orders";
import { hashToken } from "@/server/seal";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs, failure } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { handleProviderEvent, refreshOrderPayments, refreshPayment, simulateTestOutcome, startPayment } from "./index";
import { START_WAIT_MS } from "./payments";
import { RECONCILE_BATCH, reconcilePayments } from "./reconcile";
import { testProvider } from "./providers/test";

// Paying an order: one payment per order at a time, what the provider says decides, and a message
// that arrives twice changes nothing the second time (design doc 02 §2.10).

let performanceId: string;
const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null };
const returnUrl = (token: string) => `/t/${token}`;

/** An order waiting for payment: two seats of € 12,50. */
async function placedOrder(now = new Date(), seatOffset = 0) {
  const keys = await seatKeysOf(performanceId);
  const cart = await holdSeats({ token: null, performanceId, seatKeys: [keys[seatOffset]!, keys[seatOffset + 1]!] }, now);
  await checkout({ token: cart.token!, buyer, locale: "nl", choices: [] }, now);
  return { token: cart.token!, expiresAt: cart.expiresAt };
}

/** The "bank's" answer, written down directly: the webhook that would announce it was lost. */
const bankSays = (providerPaymentId: string, state: string) =>
  db()
    .update(payment)
    .set({ providerData: sql`${payment.providerData} || ${JSON.stringify({ testState: state })}::jsonb` })
    .where(eq(payment.providerPaymentId, providerPaymentId));

/** Moves a payment's end, as time passing would. */
const agePayment = (providerPaymentId: string, expiresAt: Date) =>
  db().update(payment).set({ expiresAt }).where(eq(payment.providerPaymentId, providerPaymentId));

/** Keeps the order alive past its payment's grace, as a longer basket time would. */
const setOrderExpiry = (token: string, expiresAt: Date) =>
  db()
    .update(order)
    .set({ expiresAt })
    .where(eq(order.accessTokenHash, hashToken(token)));
const theOrder = async () => (await db().select().from(order))[0]!;
const payments = () => db().select().from(payment);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  ({ performanceId } = await publishedRowEvent(await signInAs("admin")));
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("startPayment", () => {
  it("starts one payment, gives the same one back and keeps the seats until it runs out plus the grace", async () => {
    const now = new Date();
    const { token, expiresAt } = await placedOrder(now);
    const first = await startPayment(token, returnUrl, now);
    expect(first).toMatchObject({ status: "pending", checkoutUrl: expect.stringMatching(/^\/pay\/test\/test_/) });
    expect(first.expiresAt!.getTime()).toBeGreaterThan(expiresAt.getTime());

    expect(await startPayment(token, returnUrl, now)).toEqual(first);
    const [row] = await payments();
    expect(await payments()).toHaveLength(1);
    expect(row).toMatchObject({ amountCents: 2500, provider: "test", status: "pending" });
    // The order and its seats are held until the payment runs out plus the grace, not only until the basket's
    // time; the buyer sees the payment's own end as the deadline (first.expiresAt).
    const heldUntil = new Date(first.expiresAt!.getTime() + PAYMENT_GRACE_MS);
    expect((await theOrder()).expiresAt).toEqual(heldUntil);
    const seats = await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"));
    expect(seats.map((s) => s.holdExpiresAt)).toEqual([heldUntil, heldUntil]);
  });

  it("makes one payment of two clicks at once", async () => {
    const { token } = await placedOrder();
    const results = await Promise.all([startPayment(token, returnUrl), startPayment(token, returnUrl)]);
    expect(results[0]).toEqual(results[1]);
    expect(await payments()).toHaveLength(1);
  });

  it("gives up on a payment that was asked for long ago and never answered, and starts a new one", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const [theOne] = await db().select({ id: order.id, totalCents: order.totalCents }).from(order);
    // As left behind by a crash between asking the provider and writing its answer down.
    const createdAt = new Date(now.getTime() - START_WAIT_MS - 1000);
    await db().insert(payment).values({ orderId: theOne!.id, provider: "test", amountCents: theOne!.totalCents, createdAt });

    expect(await startPayment(token, returnUrl, now)).toMatchObject({ status: "pending" });
    expect((await payments()).map((p) => p.status).sort()).toEqual(["failed", "pending"]);
  });

  it("asks the provider without holding the order or its payment locked", async () => {
    const { token } = await placedOrder();
    const createPayment = testProvider.createPayment;
    const spy = vi.spyOn(testProvider, "createPayment").mockImplementation(async (ctx, input) => {
      // A slow provider must not keep others (the job that ends baskets, a webhook) waiting.
      await db().transaction(async (tx) => {
        await tx.select().from(order).for("update", { noWait: true });
        await tx.select().from(payment).for("update", { noWait: true });
      });
      return createPayment(ctx, input);
    });
    try {
      expect(await startPayment(token, returnUrl)).toMatchObject({ status: "pending" });
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it("gives no link when the basket ran out and its seats were taken while the provider was asked", async () => {
    const now = new Date();
    const { token, expiresAt } = await placedOrder(now);
    const createPayment = testProvider.createPayment;
    const spy = vi.spyOn(testProvider, "createPayment").mockImplementation(async (ctx, input) => {
      // The basket's time runs out during the call, and another buyer takes its seats before the minutely job ran.
      const later = new Date(expiresAt.getTime() + 1000);
      const other = await holdSeats({ token: null, performanceId, seatKeys: (await seatKeysOf(performanceId)).slice(0, 2) }, later);
      expect(other.seats).toHaveLength(2);
      return createPayment(ctx, input);
    });
    try {
      expect((await failure(startPayment(token, returnUrl, now))).code).toBe("order_not_payable");
    } finally {
      spy.mockRestore();
    }
    expect((await payments()).map((p) => p.status)).toEqual(["failed"]);
  });

  it("marks the payment failed when the provider refuses, and lets the buyer try again", async () => {
    const { token } = await placedOrder();
    const spy = vi.spyOn(testProvider, "createPayment").mockRejectedValueOnce(new Error("down"));
    try {
      expect((await failure(startPayment(token, returnUrl))).code).toBe("payment_provider_error");
    } finally {
      spy.mockRestore();
    }
    expect((await payments()).map((p) => p.status)).toEqual(["failed"]);
    expect(await startPayment(token, returnUrl)).toMatchObject({ status: "pending" });
  });

  it("refuses what is no order, an order that is paid and an order that ran out", async () => {
    expect((await failure(startPayment("x".repeat(43), returnUrl))).code).toBe("order_not_found");
    const now = new Date();
    const last = (await seatKeysOf(performanceId)).at(-1)!;
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [last] }, now);
    // A basket is no order yet.
    expect((await failure(startPayment(cart.token!, returnUrl, now))).code).toBe("order_not_found");

    const { token, expiresAt } = await placedOrder(now);
    expect((await failure(startPayment(token, returnUrl, new Date(expiresAt.getTime() + 1000)))).code).toBe("order_not_payable");
  });
});

describe("what the provider says", () => {
  it("confirms a paid order whose sealed secret cannot be opened (another BETTER_AUTH_SECRET): tickets, no mail", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    // Sealed under another secret: the auth tag no longer matches.
    await db().update(order).set({ accessTokenSealed: "AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA" });
    const [p] = await payments();
    await simulateTestOutcome(p!.providerPaymentId!, "paid");

    expect(await theOrder()).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect(await db().select().from(emailLog).where(eq(emailLog.template, "orderConfirmed"))).toHaveLength(0);
  });

  it("does not confirm a paid order whose performance was cancelled meanwhile: no tickets, flagged", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    await updatePerformance(performanceId, { status: "cancelled" }, SYSTEM_ACTOR);
    const [p] = await payments();
    await simulateTestOutcome(p!.providerPaymentId!, "paid");

    expect((await payments())[0]).toMatchObject({ status: "paid", providerData: expect.objectContaining({ needsAttention: true }) });
    expect(await theOrder()).toMatchObject({ status: "pending_payment" });
    expect(await db().select().from(ticket)).toHaveLength(0);
  });

  it("starts no payment for a performance that was cancelled", async () => {
    const { token } = await placedOrder();
    await updatePerformance(performanceId, { status: "cancelled" }, SYSTEM_ACTOR);
    expect((await failure(startPayment(token, returnUrl))).code).toBe("order_not_payable");
  });

  it("confirms the order once paid: tickets made, seats sold, and a repeat changes nothing", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    await simulateTestOutcome(p!.providerPaymentId!, "paid");

    expect((await payments())[0]).toMatchObject({ status: "paid" });
    expect((await payments())[0]!.paidAt).not.toBeNull();
    expect(await theOrder()).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "sold"))).toHaveLength(2);
    expect((await findOrder(token))!.tickets).toHaveLength(2);

    // The same message again, and another message about the same payment: nothing more is made.
    const message = { externalEventId: "same-id", providerPaymentId: p!.providerPaymentId!, payload: {} };
    expect(await handleProviderEvent("test", message)).toBe("processed");
    expect(await handleProviderEvent("test", message)).toBe("duplicate");
    await simulateTestOutcome(p!.providerPaymentId!, "paid");
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect(await db().select().from(webhookEvent).where(eq(webhookEvent.externalId, "same-id"))).toHaveLength(1);
  });

  it("lets the buyer try again after a payment failed or was cancelled", async () => {
    const { token } = await placedOrder();
    for (const outcome of ["failed", "cancelled"]) {
      const started = await startPayment(token, returnUrl);
      const live = (await payments()).find((p) => p.checkoutUrl === started.checkoutUrl)!;
      await simulateTestOutcome(live.providerPaymentId!, outcome);
      expect((await payments()).find((p) => p.id === live.id)!.status).toBe(outcome);
      expect(await theOrder()).toMatchObject({ status: "pending_payment" });
      expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(2);
    }
    expect(await payments()).toHaveLength(2);
    // A payment that failed is not undone by a later "failed", and nothing was sold.
    expect(await db().select().from(ticket)).toHaveLength(0);
    expect((await findOrder(token))!.payment).toMatchObject({ status: "cancelled" });
  });

  it("waits for the order when it is locked, without holding the payment (no deadlock with ending baskets)", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    let message!: Promise<unknown>;
    // As the job that ends baskets does: the order first, then its payments.
    await db().transaction(async (tx) => {
      await tx.select().from(order).for("update");
      message = simulateTestOutcome(p!.providerPaymentId!, "paid");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.execute(sql`set local lock_timeout = '2s'`);
      await tx.update(payment).set({ updatedAt: new Date() }).where(eq(payment.id, p!.id));
    });
    await message;
    expect(await theOrder()).toMatchObject({ status: "confirmed" });
  });

  it("ignores a genuine message about a payment it does not know: 200, nothing kept", async () => {
    await placedOrder();
    // Another payment in the same provider account: genuine, but not ours.
    expect(await handleProviderEvent("test", { externalEventId: "x", providerPaymentId: "test_nope", payload: {} })).toBe("ignored");
    expect(await db().select().from(webhookEvent)).toHaveLength(0);
    // Unknown providers are refused outright.
    expect((await failure(handleProviderEvent("nope", { externalEventId: "y", providerPaymentId: "z", payload: {} }))).code).toBe(
      "webhook_invalid",
    );
  });
});

describe("time", () => {
  it("lets an unpaid order and its payment run out together, the seats only after the grace", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const started = await startPayment(token, returnUrl, now);
    expect(await expireCarts(new Date(started.expiresAt!.getTime() - 1000))).toBe(0);
    // Within the grace the seats stay held: the provider may still be settling the payment.
    expect(await expireCarts(new Date(started.expiresAt!.getTime() + 1000))).toBe(0);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(2);
    expect(await expireCarts(new Date(started.expiresAt!.getTime() + PAYMENT_GRACE_MS + 1000))).toBe(1);
    expect((await payments())[0]).toMatchObject({ status: "expired" });
    expect(await theOrder()).toMatchObject({ status: "expired" });
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(0);
  });

  it("keeps the money when it arrives after the order ran out, and makes it visible", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const started = await startPayment(token, returnUrl, now);
    await expireCarts(new Date(started.expiresAt!.getTime() + PAYMENT_GRACE_MS + 1000));
    const [p] = await payments();
    await simulateTestOutcome(p!.providerPaymentId!, "paid");

    const [after] = await payments();
    expect(after).toMatchObject({ status: "paid" });
    expect(after!.providerData).toMatchObject({ needsAttention: true });
    // The order is not brought back to life by it: a person decides (refund or remake).
    expect(await theOrder()).toMatchObject({ status: "expired" });
    expect(await db().select().from(ticket)).toHaveLength(0);
    // The people who can refund are told.
    expect(await attentionMails()).toEqual([{ toEmail: "admin@test.lidmaat", template: "paymentNeedsAttention" }]);
  });

  it("does not confirm an order whose seats went to another buyer after its time, though it was still waiting", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const started = await startPayment(token, returnUrl, now);
    // The order's time is over but nothing ended it yet: another buyer takes its seats (after the grace).
    const later = new Date(started.expiresAt!.getTime() + PAYMENT_GRACE_MS + 1000);
    const other = await holdSeats({ token: null, performanceId, seatKeys: (await seatKeysOf(performanceId)).slice(0, 2) }, later);
    expect(other.seats).toHaveLength(2);

    const [p] = await payments();
    await simulateTestOutcome(p!.providerPaymentId!, "paid");
    expect((await payments())[0]).toMatchObject({ status: "paid", providerData: expect.objectContaining({ needsAttention: true }) });
    expect(await theOrder()).toMatchObject({ status: "pending_payment" });
    expect(await db().select().from(ticket)).toHaveLength(0);
    // The seats stay with the other buyer.
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "sold"))).toHaveLength(0);
    expect(await attentionMails()).toHaveLength(1);
  });
});

it("does not confirm an order that lost a free seat after its time", async () => {
  const now = new Date();
  const { token } = await placedOrder(now);
  const [mine] = await db().select().from(order);
  const lines = await db().select().from(orderLine).where(eq(orderLine.orderId, mine!.id)).orderBy(asc(orderLine.id));
  // The second seat was a free child ticket: what is left still adds up to what was paid.
  await db().update(orderLine).set({ unitPriceCents: 0, totalCents: 0 }).where(eq(orderLine.id, lines[1]!.id));
  await db().update(order).set({ totalCents: 1250, subtotalCents: 1250 });
  const started = await startPayment(token, returnUrl, now);
  const later = new Date(started.expiresAt!.getTime() + PAYMENT_GRACE_MS + 1000);
  const [free] = await db().select().from(seat).where(eq(seat.id, lines[1]!.seatId!));
  await holdSeats({ token: null, performanceId, seatKeys: [free!.seatKey], allowSingles: true }, later);
  const [p] = await payments();
  await simulateTestOutcome(p!.providerPaymentId!, "paid");
  expect((await payments())[0]).toMatchObject({ status: "paid", providerData: expect.objectContaining({ needsAttention: true }) });
  expect(await db().select().from(ticket)).toHaveLength(0);
});

const attentionMails = () =>
  db()
    .select({ toEmail: emailLog.toEmail, template: emailLog.template })
    .from(emailLog)
    .where(eq(emailLog.template, "paymentNeedsAttention"));

describe("a missed webhook is caught up", () => {
  it("when the buyer comes back: the order page asks once and the payment is applied", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "paid"); // no webhook came

    const refreshed = await refreshOrderPayments(token, now);
    expect(refreshed).toMatchObject({ status: "paid" });
    expect(await theOrder()).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect((await payments())[0]).toMatchObject({ status: "paid", providerSettledAt: expect.any(Date) });
  });

  it("by the background job when the buyer does not come back", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const started = await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "paid");

    // Not before the payment's end:
    expect((await reconcilePayments(now)).checked).toBe(0);
    const later = new Date(started.expiresAt!.getTime() + 1000);
    const result = await reconcilePayments(later);
    expect(result).toMatchObject({ checked: 1, failed: 0 });
    expect(await theOrder()).toMatchObject({ status: "confirmed" });
    expect((await payments())[0]).toMatchObject({ status: "paid", providerSettledAt: expect.any(Date) });
  });

  it("picks up a payment we ended ourselves (expired) that the provider had not settled yet", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const started = await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "expired");
    await expireCarts(new Date(started.expiresAt!.getTime() + PAYMENT_GRACE_MS + 1000));
    expect((await payments())[0]).toMatchObject({ status: "expired", providerSettledAt: null });

    const result = await reconcilePayments(new Date(started.expiresAt!.getTime() + PAYMENT_GRACE_MS + 2000));
    expect(result.checked).toBe(1);
    expect((await payments())[0]).toMatchObject({ status: "expired", providerSettledAt: expect.any(Date) });
  });

  it("stops asking a day after the payment's end", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    const started = await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "pending"); // the bank never decided
    const longAgo = new Date(started.expiresAt!.getTime() + 25 * 60 * 60_000);
    const result = await reconcilePayments(longAgo);
    expect(result).toMatchObject({ checked: 0, leftAlone: 1 });
    expect((await payments())[0]).toMatchObject({ status: "pending", providerSettledAt: null });
  });

  /** A full batch of payments we ended that the provider still calls pending, older than any made after them. */
  async function unsettledBatch(expiresAt: Date) {
    const [theOne] = await db().select({ id: order.id }).from(order);
    await db()
      .insert(payment)
      .values(
        Array.from({ length: RECONCILE_BATCH }, (_, i) => ({
          orderId: theOne!.id,
          provider: "test" as const,
          amountCents: 100,
          status: "expired" as const,
          providerPaymentId: `unsettled_${i}`,
          expiresAt,
        })),
      );
  }

  it("payments it stopped asking about do not take the place of newer ones", async () => {
    const now = new Date();
    await placedOrder(now);
    await unsettledBatch(new Date(now.getTime() - 48 * 60 * 60_000));
    const { token } = await placedOrder(now, 2);
    const started = await startPayment(token, returnUrl, now);
    const [p] = await db().select().from(payment).where(eq(payment.checkoutUrl, started.checkoutUrl!));
    await bankSays(p!.providerPaymentId!, "paid");

    const result = await reconcilePayments(new Date(started.expiresAt!.getTime() + 1000));
    expect(result).toMatchObject({ checked: 1, leftAlone: RECONCILE_BATCH, next: null });
    expect((await db().select().from(order).where(eq(order.id, p!.orderId)))[0]).toMatchObject({ status: "confirmed" });
  });

  it("goes past a full batch that stays unsettled, and ends", async () => {
    const now = new Date();
    await placedOrder(now);
    await unsettledBatch(new Date(now.getTime() - 60_000));
    const { token } = await placedOrder(now, 2);
    const started = await startPayment(token, returnUrl, now);
    const [p] = await db().select().from(payment).where(eq(payment.checkoutUrl, started.checkoutUrl!));
    await bankSays(p!.providerPaymentId!, "paid");
    const later = new Date(started.expiresAt!.getTime() + 1000);

    const first = await reconcilePayments(later);
    expect(first).toMatchObject({ checked: RECONCILE_BATCH, next: expect.any(String) });
    const second = await reconcilePayments(later, first.next);
    expect(second).toMatchObject({ checked: 1, next: null });
    expect((await db().select().from(order).where(eq(order.id, p!.orderId)))[0]).toMatchObject({ status: "confirmed" });
  });

  it("one failing payment does not hold up the others, and ending baskets goes on regardless", async () => {
    const now = new Date();
    const a = await placedOrder(now, 0);
    const startedA = await startPayment(a.token, returnUrl, now);
    const b = await placedOrder(new Date(now.getTime() + 2000), 2);
    const startedB = await startPayment(b.token, returnUrl, new Date(now.getTime() + 2000));
    const [pa] = await db().select().from(payment).where(eq(payment.checkoutUrl, startedA.checkoutUrl!));
    const [pb] = await db().select().from(payment).where(eq(payment.checkoutUrl, startedB.checkoutUrl!));
    await bankSays(pa!.providerPaymentId!, "paid");
    const spy = vi.spyOn(testProvider, "getStatus").mockImplementation(async (_ctx, { providerPaymentId, data }) => {
      if (providerPaymentId === pb!.providerPaymentId) throw new Error("provider down");
      const state = data.testState;
      return {
        state: state === "paid" || state === "failed" || state === "cancelled" || state === "expired" ? state : "pending",
        amountCents: null,
        currency: null,
      };
    });
    try {
      const later = new Date(Math.max(startedA.expiresAt!.getTime(), startedB.expiresAt!.getTime()) + 1000);
      const result = await reconcilePayments(later);
      expect(result).toMatchObject({ checked: 2, failed: 1 });
    } finally {
      spy.mockRestore();
    }
    // The payment that could be asked was still processed:
    expect((await db().select().from(payment).where(eq(payment.id, pa!.id)))[0]).toMatchObject({
      status: "paid",
      providerSettledAt: expect.any(Date),
    });
    expect((await db().select().from(order).where(eq(order.id, pa!.orderId)))[0]).toMatchObject({ status: "confirmed" });
    // The other order's seats are released all the same (a different queue, a different job):
    const end = new Date(startedB.expiresAt!.getTime() + PAYMENT_GRACE_MS + 1000);
    expect(await expireCarts(end)).toBe(1);
    expect((await db().select().from(order).where(eq(order.id, pb!.orderId)))[0]).toMatchObject({ status: "expired" });
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(0);
  });

  it("webhook, refresh and the background job at once confirm the order once", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "paid");
    const later = new Date(now.getTime() + 1000);
    await Promise.all([
      handleProviderEvent("test", { externalEventId: "evt-1", providerPaymentId: p!.providerPaymentId!, payload: {} }),
      refreshPayment("test", p!.providerPaymentId!, later),
      refreshOrderPayments(token, later),
      reconcilePayments(new Date(p!.expiresAt!.getTime() + 1000)),
    ]);
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect(await theOrder()).toMatchObject({ status: "confirmed" });
    expect(await attentionMails()).toHaveLength(0);
  });
});

describe("money that does not confirm the order", () => {
  it("flags a payment that comes in after the order was cancelled: one mail, a repeat none", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await cancelOrder((await theOrder()).id, {}, SYSTEM_ACTOR, now);
    expect((await payments())[0]).toMatchObject({ status: "cancelled" });

    // The money still came in:
    await simulateTestOutcome(p!.providerPaymentId!, "paid");
    expect((await payments())[0]).toMatchObject({ status: "paid", providerData: expect.objectContaining({ needsAttention: true }) });
    expect(await theOrder()).toMatchObject({ status: "cancelled" });
    expect(await attentionMails()).toHaveLength(1);

    // A repeated message about the same paid payment does nothing:
    await handleProviderEvent("test", { externalEventId: "again-1", providerPaymentId: p!.providerPaymentId!, payload: {} });
    await simulateTestOutcome(p!.providerPaymentId!, "paid");
    expect(await attentionMails()).toHaveLength(1);
  });

  it("flags a second paid payment on an already confirmed order: one mail", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    await startPayment(token, returnUrl, now);
    const [p1] = await payments();
    await simulateTestOutcome(p1!.providerPaymentId!, "paid");
    expect(await theOrder()).toMatchObject({ status: "confirmed" });

    // The buyer paid twice: a second payment, made directly (the order itself is no longer payable).
    const [theOne] = await db().select().from(order);
    await db()
      .insert(payment)
      .values({
        orderId: theOne!.id,
        provider: "test",
        amountCents: theOne!.totalCents,
        status: "pending",
        providerPaymentId: "test_second",
        checkoutUrl: "/pay/test/test_second",
        expiresAt: new Date(now.getTime() + 15 * 60_000),
      });
    await simulateTestOutcome("test_second", "paid");
    const second = (await payments()).find((p) => p.providerPaymentId === "test_second")!;
    expect(second).toMatchObject({ status: "paid", providerData: expect.objectContaining({ needsAttention: true }) });
    expect(await db().select().from(ticket)).toHaveLength(2); // no extra tickets
    expect(await attentionMails()).toHaveLength(1);

    // Again about the same payment: nothing more.
    await handleProviderEvent("test", { externalEventId: "again-2", providerPaymentId: "test_second", payload: {} });
    expect(await attentionMails()).toHaveLength(1);
  });

  it("does not confirm an order when the provider charged another amount: paid, flagged, no tickets", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    await startPayment(token, returnUrl, now);
    const [p] = await payments();
    // The "bank" charged one cent less than we asked.
    await db()
      .update(payment)
      .set({ providerData: sql`${payment.providerData} || ${JSON.stringify({ testAmountCents: p!.amountCents - 1 })}::jsonb` })
      .where(eq(payment.id, p!.id));
    await simulateTestOutcome(p!.providerPaymentId!, "paid");

    const [after] = await payments();
    expect(after).toMatchObject({ status: "paid" });
    expect(after!.providerData).toMatchObject({ needsAttention: true });
    expect(await theOrder()).toMatchObject({ status: "pending_payment" });
    expect(await db().select().from(ticket)).toHaveLength(0);
    expect(await attentionMails()).toEqual([{ toEmail: "admin@test.lidmaat", template: "paymentNeedsAttention" }]);
  });

  it("confirms the order when the provider charged exactly what we asked", async () => {
    const now = new Date();
    const { token } = await placedOrder(now);
    await startPayment(token, returnUrl, now);
    const [p] = await payments();
    await db()
      .update(payment)
      .set({ providerData: sql`${payment.providerData} || ${JSON.stringify({ testAmountCents: p!.amountCents })}::jsonb` })
      .where(eq(payment.id, p!.id));
    await simulateTestOutcome(p!.providerPaymentId!, "paid");

    expect(await theOrder()).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    expect(await attentionMails()).toHaveLength(0);
  });
});

describe("starting again after a payment ended", () => {
  it("processes a payment the provider says is paid: no new payment, the buyer does not pay again", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "paid");
    // Its time is over per our clock, within the grace:
    await agePayment(p!.providerPaymentId!, new Date(Date.now() - 1000));
    const again = await startPayment(token, returnUrl);
    expect(again).toMatchObject({ status: "paid" });
    expect(await payments()).toHaveLength(1);
    expect(await theOrder()).toMatchObject({ status: "confirmed" });
  });

  it("starts a new payment when the provider ended the old one, the grace has passed and the order is still alive", async () => {
    const { token } = await placedOrder();
    const started = await startPayment(token, returnUrl);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "expired");
    await agePayment(p!.providerPaymentId!, new Date(Date.now() - PAYMENT_GRACE_MS - 60_000));
    await setOrderExpiry(token, new Date(Date.now() + 30 * 60_000));
    const aliveUntil = (await theOrder()).expiresAt!;

    const again = await startPayment(token, returnUrl);
    expect(again).toMatchObject({ status: "pending" });
    expect(again.checkoutUrl).not.toBe(started.checkoutUrl);
    expect((await payments()).map((x) => x.status).sort()).toEqual(["expired", "pending"]);
    // The seats are not held another payment's time beyond the order's own end:
    expect((await theOrder()).expiresAt).toEqual(aliveUntil);
  });

  it("makes one new payment of two clicks at once after the old one ended", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "expired");
    await agePayment(p!.providerPaymentId!, new Date(Date.now() - PAYMENT_GRACE_MS - 60_000));
    await setOrderExpiry(token, new Date(Date.now() + 30 * 60_000));
    const [r1, r2] = await Promise.all([startPayment(token, returnUrl), startPayment(token, returnUrl)]);
    expect(r1).toEqual(r2);
    expect(await payments()).toHaveLength(2);
  });

  it("starts nothing while the provider still says pending, and tells the buyer it is being checked", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    await agePayment(p!.providerPaymentId!, new Date(Date.now() - PAYMENT_GRACE_MS - 60_000));
    await setOrderExpiry(token, new Date(Date.now() + 30 * 60_000));
    // The "bank" has not decided (testState still pending) and no webhook came:
    expect((await failure(startPayment(token, returnUrl))).code).toBe("payment_being_checked");
    expect(await payments()).toHaveLength(1);
  });

  it("starts nothing when the provider cannot be reached", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    await agePayment(p!.providerPaymentId!, new Date(Date.now() - PAYMENT_GRACE_MS - 60_000));
    await setOrderExpiry(token, new Date(Date.now() + 30 * 60_000));
    const spy = vi.spyOn(testProvider, "getStatus").mockRejectedValueOnce(new Error("down"));
    try {
      expect((await failure(startPayment(token, returnUrl))).code).toBe("payment_being_checked");
    } finally {
      spy.mockRestore();
    }
    expect(await payments()).toHaveLength(1);
  });

  it("starts nothing within the grace, and the seats are released only when it ends", async () => {
    const { token } = await placedOrder();
    await startPayment(token, returnUrl);
    const [p] = await payments();
    await bankSays(p!.providerPaymentId!, "expired");
    // The payment's time is over, the hold still runs (order end = payment end + grace):
    const end = new Date(Date.now() - 1000);
    await agePayment(p!.providerPaymentId!, end);
    await setOrderExpiry(token, new Date(end.getTime() + PAYMENT_GRACE_MS));
    expect((await failure(startPayment(token, returnUrl))).code).toBe("payment_being_checked");
    expect(await payments()).toHaveLength(1);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(2);
    // The grace is not extra time to pay: after it the seats are free and no new payment was made.
    await expireCarts(new Date(end.getTime() + PAYMENT_GRACE_MS + 1000));
    expect(await theOrder()).toMatchObject({ status: "expired" });
    expect(await payments()).toHaveLength(1);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(0);
  });
});
