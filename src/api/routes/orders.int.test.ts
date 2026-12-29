import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog, emailLog, order, payment, paymentProviderAccount, performanceSeat, refund, ticket } from "@/db/schema";
import { deleteOldMailLogs } from "@/modules/mail/log";
import { checkout, expireCarts, findOrder, holdSeats, reconcileRefunds } from "@/modules/orders";
import { ProviderRefusedError, simulateTestOutcome, startPayment } from "@/modules/payments";
import { testProvider } from "@/modules/payments/providers/test";
import type { PaymentProviderModule } from "@/modules/payments/types";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { apiCall, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";

// Orders for the staff: finding and reading them, cancelling, the note, settling a late payment and
// sending the tickets again. The people who may do what are in design doc 05 §6.

const api = createApi();
const call = (cookie: string, method: string, path: string, body?: object) => apiCall(api, method, path, { cookie, body });
const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: "0470 12 34 56" };
let admin: string;
let performanceId: string;

async function placedOrder(now = new Date()) {
  const [a, b] = (await seatKeysOf(performanceId)) as [string, string];
  const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] }, now);
  await checkout({ token: cart.token!, buyer, locale: "nl", choices: [] }, now);
  return cart.token!;
}
async function paidOrder() {
  const token = await placedOrder();
  await startPayment(token, (t) => `/t/${t}`);
  const [p] = await db().select().from(payment);
  await simulateTestOutcome(p!.providerPaymentId!, "paid");
  return token;
}
const orderId = async () => (await db().select().from(order))[0]!.id;
const mails = (template: string) => db().select().from(emailLog).where(eq(emailLog.template, template));

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  ({ performanceId } = await publishedRowEvent(admin));
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("GET /orders", () => {
  it("lists orders newest first, finds them by number, name or e-mail and by status", async () => {
    await paidOrder();
    const res = await call(admin, "GET", "/orders");
    expect(res.status).toBe(200);
    const { orders, total } = await res.json();
    expect(total).toBe(1);
    expect(orders[0]).toMatchObject({
      status: "confirmed",
      buyerName: "Jan Peeters",
      buyerEmail: "jan@example.com",
      totalCents: 2500,
      needsAttention: false,
    });
    const number = orders[0].number as string;

    for (const q of [number, number.slice(-4), "peeters", "JAN P", "example.com"]) {
      expect((await (await call(admin, "GET", `/orders?q=${encodeURIComponent(q)}`)).json()).total).toBe(1);
    }
    expect((await (await call(admin, "GET", "/orders?q=nobody")).json()).total).toBe(0);
    expect((await (await call(admin, "GET", "/orders?status=confirmed")).json()).total).toBe(1);
    expect((await (await call(admin, "GET", "/orders?status=expired")).json()).total).toBe(0);
    // A percent sign typed in the box is a letter, not "everything".
    expect((await (await call(admin, "GET", "/orders?q=%25")).json()).total).toBe(0);
  });

  it("leaves out baskets that were never ordered", async () => {
    const [a] = await seatKeysOf(performanceId);
    await holdSeats({ token: null, performanceId, seatKeys: [a!] });
    expect((await (await call(admin, "GET", "/orders")).json()).total).toBe(0);
  });

  it("leaves out orders that ran out unpaid, unless asked for by status", async () => {
    await placedOrder(new Date(Date.now() - 60 * 60_000));
    await expireCarts();
    expect(await db().select().from(order)).toMatchObject([{ status: "expired" }]);
    expect((await (await call(admin, "GET", "/orders")).json()).total).toBe(0);
    expect((await (await call(admin, "GET", "/orders?status=expired")).json()).total).toBe(1);
  });

  it("is for staff with orders.view: the board and the box office yes, a scanner no", async () => {
    await paidOrder();
    expect((await call(await signInAs("board"), "GET", "/orders")).status).toBe(200);
    expect((await call(await signInAs("box_office"), "GET", "/orders")).status).toBe(200);
    expect((await call(await signInAs("scanner"), "GET", "/orders")).status).toBe(403);
    expect((await api.request("http://localhost:3000/api/v1/orders")).status).toBe(401);
  });
});

describe("GET /orders/{id}", () => {
  it("reads one order with its lines, tickets and payments", async () => {
    await paidOrder();
    const res = await call(admin, "GET", `/orders/${await orderId()}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      status: "confirmed",
      channel: "online",
      buyer: { firstName: "Jan", phone: "0470 12 34 56" },
      totalCents: 2500,
    });
    expect(body.lines).toHaveLength(2);
    expect(body.tickets).toHaveLength(2);
    expect(body.payments).toMatchObject([{ provider: "test", status: "paid", amountCents: 2500, needsAttention: false }]);
  });

  it("gives the buyer's page (with the tickets) only to staff who may create orders", async () => {
    await paidOrder();
    const id = await orderId();
    const page = async (cookie: string) =>
      ((await (await call(cookie, "GET", `/orders/${id}`)).json()) as { buyerPage: string | null }).buyerPage;
    expect(await page(await signInAs("box_office"))).toMatch(/^\/t\//);
    expect(await page(await signInAs("board"))).toBeNull();
  });

  it("answers 404 for an unknown order and for a basket", async () => {
    expect((await call(admin, "GET", "/orders/019e0000-0000-7000-8000-000000000000")).status).toBe(404);
    const [a] = await seatKeysOf(performanceId);
    await holdSeats({ token: null, performanceId, seatKeys: [a!] });
    expect((await call(admin, "GET", `/orders/${await orderId()}`)).status).toBe(404);
  });
});

describe("POST /orders/{id}/cancel", () => {
  it("cancels a confirmed order: tickets invalid, seats free again, the buyer told, and it is in the audit trail", async () => {
    const token = await paidOrder();
    const id = await orderId();
    const res = await call(admin, "POST", `/orders/${id}/cancel`);
    expect(res.status).toBe(204);

    expect(await db().select().from(order)).toMatchObject([{ status: "cancelled" }]);
    expect((await db().select().from(order))[0]!.cancelledAt).not.toBeNull();
    expect((await db().select().from(ticket)).map((t) => t.status)).toEqual(["cancelled", "cancelled"]);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "available"))).toHaveLength(6);
    expect((await findOrder(token))!.status).toBe("cancelled");
    expect(await mails("orderCancelled")).toMatchObject([{ toEmail: "jan@example.com", locale: "nl" }]);
    // The money that came in is still there to settle.
    expect(await db().select().from(payment)).toMatchObject([{ status: "paid" }]);
    const audit = await (await call(admin, "GET", "/audit?group=order")).json();
    expect(audit.events).toMatchObject([{ action: "order.cancel", entityLabel: expect.stringMatching(/^\d{4}-\d+$/) }]);

    // The seats can be bought again, and the cancelled order cannot be cancelled twice.
    const [a, b] = (await seatKeysOf(performanceId)) as [string, string];
    expect(await holdSeats({ token: null, performanceId, seatKeys: [a, b] })).toBeTruthy();
    expect((await call(admin, "POST", `/orders/${id}/cancel`)).status).toBe(409);
  });

  it("cancels an order that waits for payment and gives up its open payment", async () => {
    const token = await placedOrder();
    await startPayment(token, (t) => `/t/${t}`);
    const id = await orderId();
    expect((await call(admin, "POST", `/orders/${id}/cancel`)).status).toBe(204);
    expect(await db().select().from(order)).toMatchObject([{ status: "cancelled" }]);
    expect(await db().select().from(payment)).toMatchObject([{ status: "cancelled" }]);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "held"))).toHaveLength(0);
  });

  it("refuses an order that ran out, and is for orders.refund only", async () => {
    await placedOrder(new Date(Date.now() - 60 * 60_000));
    await expireCarts();
    const id = await orderId();
    expect((await call(admin, "POST", `/orders/${id}/cancel`)).status).toBe(409);
    expect(await (await call(admin, "POST", `/orders/${id}/cancel`)).json()).toMatchObject({ code: "order_not_cancellable" });
    expect((await call(await signInAs("box_office"), "POST", `/orders/${id}/cancel`)).status).toBe(403);
    expect((await call(await signInAs("board"), "POST", `/orders/${id}/cancel`)).status).toBe(403);
  });
});

describe("cancelling some of the tickets", () => {
  const tickets = () => db().select().from(ticket).orderBy(ticket.createdAt, ticket.id);
  const detail = async (id: string) => (await call(admin, "GET", `/orders/${id}`)).json();

  it("cancels one ticket and records what was paid back for it; the rest of the order stays", async () => {
    const token = await paidOrder();
    const id = await orderId();
    const [first, second] = await tickets();
    expect((await detail(id)).tickets.map((t: { priceCents: number }) => t.priceCents)).toEqual([1250, 1250]);

    const res = await call(admin, "POST", `/orders/${id}/cancel`, {
      ticketIds: [first!.id],
      refund: { amountCents: 1250, reason: "Ziek" },
    });
    expect(res.status).toBe(204);
    expect((await tickets()).map((t) => t.status)).toEqual(["cancelled", "valid"]);
    expect(await db().select().from(order)).toMatchObject([{ status: "confirmed", cancelledAt: null }]);
    expect(await db().select().from(performanceSeat).where(eq(performanceSeat.status, "available"))).toHaveLength(5);
    expect((await findOrder(token))!.tickets.map((t) => t.valid)).toEqual([false, true]);

    const after = await detail(id);
    expect(after.payments[0]).toMatchObject({ status: "paid", refundedCents: 1250, refundableCents: 0 });
    expect(after.payments[0].refunds).toMatchObject([{ amountCents: 1250, reason: "Ziek" }]);
    expect(await mails("ticketsCancelled")).toMatchObject([{ toEmail: "jan@example.com" }]);
    expect(await mails("orderCancelled")).toHaveLength(0);
    const audit = await (await call(admin, "GET", "/audit?group=order")).json();
    expect(audit.events.map((e: { action: string }) => e.action)).toEqual(["order.tickets_cancel", "order.refund"]);

    // The seat can be bought again; the last ticket cancels the whole order.
    expect(await holdSeats({ token: null, performanceId, seatKeys: [(await seatKeysOf(performanceId))[0]!] })).toBeTruthy();
    expect((await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [second!.id] })).status).toBe(204);
    expect(await db().select().from(order).where(eq(order.id, id))).toMatchObject([{ status: "cancelled" }]);
    expect(await mails("orderCancelled")).toHaveLength(1);
    expect((await detail(id)).payments[0]).toMatchObject({ refundedCents: 1250, refundableCents: 1250 });
  });

  it("lets the money be paid back later, at the payment", async () => {
    await paidOrder();
    const id = await orderId();
    const [first] = await tickets();
    expect((await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [first!.id] })).status).toBe(204);
    const pay = (await detail(id)).payments[0];
    expect(pay).toMatchObject({ refundedCents: 0, refundableCents: 1250 });
    expect(await (await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pay.id, amountCents: 1251 })).json()).toMatchObject({
      code: "refund_too_high",
      errors: [{ message: "1250" }],
    });
    expect((await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pay.id, amountCents: 1250 })).status).toBe(201);
  });

  it("changes nothing when the refund is more than the cancelled tickets are worth", async () => {
    await paidOrder();
    const id = await orderId();
    const [first] = await tickets();
    const res = await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [first!.id], refund: { amountCents: 1300 } });
    expect(await res.json()).toMatchObject({ code: "refund_too_high", errors: [{ message: "1250" }] });
    expect((await tickets()).map((t) => t.status)).toEqual(["valid", "valid"]);
    expect(await mails("ticketsCancelled")).toHaveLength(0);
  });

  it("refuses a ticket that is not a valid one of the order, and tickets of an order that waits for payment", async () => {
    await paidOrder();
    const id = await orderId();
    const [first] = await tickets();
    const unknown = { ticketIds: ["019e0000-0000-7000-8000-000000000000"] };
    expect(await (await call(admin, "POST", `/orders/${id}/cancel`, unknown)).json()).toMatchObject({ code: "ticket_not_cancellable" });
    await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [first!.id] });
    expect(await (await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [first!.id] })).json()).toMatchObject({
      code: "ticket_not_cancellable",
    });
    expect((await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [] })).status).toBe(400);

    await resetDatabase();
    await seedOrg();
    admin = await signInAs("admin");
    ({ performanceId } = await publishedRowEvent(admin));
    await placedOrder();
    expect(await (await call(admin, "POST", `/orders/${await orderId()}/cancel`, unknown)).json()).toMatchObject({
      code: "ticket_not_cancellable",
    });
  });
});

describe("the note", () => {
  it("is kept, shown to staff, cleared when empty, and written to the audit trail", async () => {
    await paidOrder();
    const id = await orderId();
    const box = await signInAs("box_office");
    expect((await call(box, "PUT", `/orders/${id}/note`, { note: "  Rolstoel, graag bij de ingang  " })).status).toBe(204);
    expect((await (await call(admin, "GET", `/orders/${id}`)).json()).internalNote).toBe("Rolstoel, graag bij de ingang");
    expect((await call(box, "PUT", `/orders/${id}/note`, { note: "" })).status).toBe(204);
    expect((await (await call(admin, "GET", `/orders/${id}`)).json()).internalNote).toBeNull();
    expect((await (await call(admin, "GET", "/audit?group=order")).json()).total).toBe(2);
    expect((await call(await signInAs("board"), "PUT", `/orders/${id}/note`, { note: "x" })).status).toBe(403);
    expect((await call(admin, "PUT", `/orders/${id}/note`, { note: "x".repeat(2001) })).status).toBe(400);
  });
});

describe("a payment that came in after the order ran out", () => {
  async function latePayment() {
    const token = await placedOrder();
    await startPayment(token, (t) => `/t/${t}`);
    // The order ran out (the seats are free) before the money arrived.
    await db()
      .update(order)
      .set({ expiresAt: new Date(Date.now() - 1000) });
    await expireCarts();
    const [p] = await db().select().from(payment);
    await db().update(payment).set({ status: "open" }).where(eq(payment.id, p!.id));
    await simulateTestOutcome(p!.providerPaymentId!, "paid");
  }

  it("is flagged, found by the filter, and settled by a person", async () => {
    await latePayment();
    const id = await orderId();
    expect(await db().select().from(order)).toMatchObject([{ status: "expired" }]);
    expect((await (await call(admin, "GET", "/orders?attention=true")).json()).orders).toMatchObject([{ id, needsAttention: true }]);
    expect((await (await call(admin, "GET", `/orders/${id}`)).json()).payments[0]).toMatchObject({ status: "paid", needsAttention: true });

    expect((await call(await signInAs("box_office"), "POST", `/orders/${id}/resolve-attention`)).status).toBe(403);
    expect((await call(admin, "POST", `/orders/${id}/resolve-attention`)).status).toBe(204);
    expect((await (await call(admin, "GET", "/orders?attention=true")).json()).total).toBe(0);
    expect((await (await call(admin, "GET", "/audit?group=order")).json()).events).toMatchObject([{ action: "order.attention_resolve" }]);
    // Again: nothing is flagged, so nothing changes and nothing more is written.
    expect((await call(admin, "POST", `/orders/${id}/resolve-attention`)).status).toBe(204);
    expect((await (await call(admin, "GET", "/audit?group=order")).json()).total).toBe(1);
  });

  it("is settled by paying it back in full", async () => {
    await latePayment();
    const id = await orderId();
    const [p] = await db().select().from(payment);
    expect((await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: p!.id, amountCents: 2500 })).status).toBe(201);
    expect((await (await call(admin, "GET", "/orders?attention=true")).json()).total).toBe(0);
  });
});

describe("POST /orders/{id}/refunds", () => {
  const paymentId = async () => (await db().select().from(payment))[0]!.id;

  it("records money paid back of a cancelled order, in parts, up to what was paid", async () => {
    await paidOrder();
    const id = await orderId();
    await call(admin, "POST", `/orders/${id}/cancel`);
    const pid = await paymentId();

    const first = await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pid, amountCents: 1000, reason: "  Ziek  " });
    expect(first.status).toBe(201);
    let detail = await (await call(admin, "GET", `/orders/${id}`)).json();
    expect(detail.payments[0]).toMatchObject({ status: "paid", refundedCents: 1000, refundableCents: 1500 });
    expect(detail.payments[0].refunds).toMatchObject([
      { id: (await first.json()).id, amountCents: 1000, reason: "Ziek", createdBy: expect.any(String) },
    ]);

    const tooMuch = await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pid, amountCents: 1501 });
    expect(tooMuch.status).toBe(409);
    expect(await tooMuch.json()).toMatchObject({ code: "refund_too_high", errors: [{ path: "amountCents", message: "1500" }] });

    expect((await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pid, amountCents: 1500 })).status).toBe(201);
    detail = await (await call(admin, "GET", `/orders/${id}`)).json();
    expect(detail.payments[0]).toMatchObject({ refundedCents: 2500, refundableCents: 0 });
    expect(detail.payments[0].refunds).toHaveLength(2);
    // The payment itself stays paid: the money did come in.
    expect(await db().select().from(payment)).toMatchObject([{ status: "paid" }]);
    const audit = await (await call(admin, "GET", "/audit?group=order")).json();
    expect(audit.events.map((e: { action: string }) => e.action)).toEqual(["order.refund", "order.refund", "order.cancel"]);
  });

  it("refuses viaProvider when the payment's provider cannot refund through its own API, and records nothing", async () => {
    await paidOrder();
    const id = await orderId();
    const pid = await paymentId();
    // The test provider has no refund API:
    const detail = await (await call(admin, "GET", `/orders/${id}`)).json();
    expect(detail.payments[0].providerRefunds).toBe(false);
    const res = await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pid, amountCents: 100, viaProvider: true });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "payment_provider_error" });
    expect(await db().select().from(refund)).toHaveLength(0);
  });

  describe("through a provider that can refund", () => {
    // The test provider, given a pretend refund API for these tests only.
    const providerRefund = vi.fn<NonNullable<PaymentProviderModule["refund"]>>();
    const providerGet = vi.fn<NonNullable<PaymentProviderModule["getRefund"]>>();
    const providerFind = vi.fn<NonNullable<PaymentProviderModule["findRefund"]>>();
    beforeEach(() => {
      Object.assign(testProvider, { refund: providerRefund, getRefund: providerGet, findRefund: providerFind });
    });
    afterEach(() => {
      for (const key of ["refund", "getRefund", "findRefund"] as const) delete testProvider[key];
      vi.resetAllMocks();
    });

    /** A cancelled, paid order: all 2500 cents can go back. */
    async function refundable() {
      await paidOrder();
      const id = await orderId();
      await call(admin, "POST", `/orders/${id}/cancel`);
      return { id, pid: await paymentId() };
    }
    const viaProvider = (id: string, pid: string, amountCents = 2500) =>
      call(admin, "POST", `/orders/${id}/refunds`, { paymentId: pid, amountCents, viaProvider: true });
    const detailOf = async (id: string) => (await (await call(admin, "GET", `/orders/${id}`)).json()).payments[0];
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

    it("pays back once, with our refund id as idempotency key, and records the provider's refund", async () => {
      const { id, pid } = await refundable();
      providerRefund.mockResolvedValueOnce({ providerRefundId: "re_1", state: "done" });
      const res = await viaProvider(id, pid);
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body).toEqual({ id: expect.any(String), status: "done" });
      expect(providerRefund).toHaveBeenCalledOnce();
      expect(providerRefund.mock.calls[0]![1]).toMatchObject({ refundId: body.id, amountCents: 2500 });
      expect(await db().select().from(refund)).toMatchObject([{ id: body.id, status: "done", mode: "api", providerRefundId: "re_1" }]);
      expect(await detailOf(id)).toMatchObject({ refundedCents: 2500, refundableCents: 0, refunds: [{ status: "done" }] });
    });

    it("never pays the same money back twice when two requests come at once", async () => {
      const { id, pid } = await refundable();
      // A slow provider: the second click arrives while the first is still waiting for it.
      let answer!: () => void;
      providerRefund.mockImplementationOnce(
        () => new Promise((resolve) => (answer = () => resolve({ providerRefundId: "re_1", state: "done" }))),
      );
      const first = viaProvider(id, pid);
      await vi.waitFor(() => expect(providerRefund).toHaveBeenCalledOnce());
      const second = await viaProvider(id, pid);
      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({ code: "refund_too_high", errors: [{ message: "0" }] });
      answer();
      expect((await first).status).toBe(201);
      expect(providerRefund).toHaveBeenCalledOnce();
      expect(await db().select().from(refund)).toHaveLength(1);
    });

    it("keeps an unanswered refund pending and reserved, and the reconcile job settles it with what the provider made", async () => {
      const { id, pid } = await refundable();
      providerRefund.mockRejectedValueOnce(new Error("timed out"));
      const res = await viaProvider(id, pid);
      expect(res.status).toBe(201);
      const { id: refundId, status } = await res.json();
      expect(status).toBe("pending");
      expect(await detailOf(id)).toMatchObject({ refundableCents: 0, refunds: [{ status: "pending" }] });

      // Too young: the request may still be waiting for the provider.
      expect(await reconcileRefunds(new Date())).toEqual({ checked: 0, failed: 0 });
      expect(providerFind).not.toHaveBeenCalled();

      providerFind.mockResolvedValueOnce({ providerRefundId: "re_1", state: "done" });
      expect(await reconcileRefunds(later(5))).toEqual({ checked: 1, failed: 0 });
      expect(providerFind.mock.calls[0]![1]).toMatchObject({ refundId });
      expect(providerRefund).toHaveBeenCalledOnce();
      expect(await db().select().from(refund)).toMatchObject([{ status: "done", providerRefundId: "re_1" }]);
    });

    it("lets a refund the provider never made fail, which frees the amount again", async () => {
      const { id, pid } = await refundable();
      providerRefund.mockRejectedValueOnce(new Error("timed out"));
      await viaProvider(id, pid);
      providerFind.mockResolvedValueOnce(null);
      expect(await reconcileRefunds(later(5))).toEqual({ checked: 1, failed: 0 });
      expect(await detailOf(id)).toMatchObject({ refundedCents: 0, refundableCents: 2500, refunds: [{ status: "failed" }] });
    });

    it("pays a part back once when the same request comes again", async () => {
      const { id, pid } = await refundable();
      providerRefund.mockResolvedValue({ providerRefundId: "re_1", state: "done" });
      for (const viaProvider of [true, false]) {
        const body = { paymentId: pid, amountCents: 1000, viaProvider, requestId: `a-random-request-id-${viaProvider}` };
        const send = async () => (await call(admin, "POST", `/orders/${id}/refunds`, body)).json();
        expect(await send()).toEqual(await send());
      }
      expect(providerRefund).toHaveBeenCalledOnce();
      expect(await detailOf(id)).toMatchObject({ refundedCents: 2000 });
    });

    it("follows a refund the provider is still paying back until it is done", async () => {
      const { id, pid } = await refundable();
      providerRefund.mockResolvedValueOnce({ providerRefundId: "re_1", state: "pending" });
      expect(await (await viaProvider(id, pid)).json()).toMatchObject({ status: "pending" });
      providerGet.mockResolvedValueOnce({ providerRefundId: "re_1", state: "pending" });
      await reconcileRefunds(later(5));
      expect(await db().select().from(refund)).toMatchObject([{ status: "pending" }]);
      providerGet.mockResolvedValueOnce({ providerRefundId: "re_1", state: "done" });
      await reconcileRefunds(later(6));
      expect(providerGet).toHaveBeenCalledWith(expect.anything(), "re_1");
      expect(providerFind).not.toHaveBeenCalled();
      expect(await db().select().from(refund)).toMatchObject([{ status: "done" }]);
    });

    it("records a refusal as failed, answers payment_provider_error and leaves the amount refundable", async () => {
      const { id, pid } = await refundable();
      providerRefund.mockRejectedValueOnce(new ProviderRefusedError("Charge already refunded"));
      const res = await viaProvider(id, pid);
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ code: "payment_provider_error" });
      expect(await detailOf(id)).toMatchObject({ refundableCents: 2500, refunds: [{ status: "failed" }] });
      // Settled: the reconcile job leaves it alone.
      expect(await reconcileRefunds(later(5))).toEqual({ checked: 0, failed: 0 });
    });

    describe("together with cancelling", () => {
      const cancelAndRefund = (id: string) =>
        call(admin, "POST", `/orders/${id}/cancel`, { refund: { amountCents: 2500, viaProvider: true } });
      const flagged = async () => (await (await call(admin, "GET", "/orders?attention=true")).json()).total;

      it("writes the refund down in the same transaction, so the promise in the mail is never lost", async () => {
        await paidOrder();
        const id = await orderId();
        providerRefund.mockRejectedValueOnce(new Error("timed out"));
        expect((await cancelAndRefund(id)).status).toBe(204);
        const { rows } = await db().execute<{ same: boolean }>(
          sql`select o.xmin::text = r.xmin::text as same from "order" o, refund r where o.id = ${id}`,
        );
        expect(rows).toEqual([{ same: true }]);
      });

      it("flags the order at once when the provider refuses: the mail promised the money", async () => {
        await paidOrder();
        const id = await orderId();
        providerRefund.mockRejectedValueOnce(new ProviderRefusedError("not allowed"));
        expect((await cancelAndRefund(id)).status).toBe(204);
        expect(await flagged()).toBe(1);
      });

      it("stops flagging the order once the refused part went back after all", async () => {
        await paidOrder();
        const id = await orderId();
        const [first] = await db().select({ id: ticket.id }).from(ticket);
        providerRefund.mockRejectedValueOnce(new ProviderRefusedError("not allowed"));
        const refund = { amountCents: 1250, viaProvider: true };
        await call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [first!.id], refund });
        expect(await flagged()).toBe(1);
        providerRefund.mockResolvedValueOnce({ providerRefundId: "re_1", state: "done" });
        expect((await viaProvider(id, await paymentId(), 1250)).status).toBe(201);
        expect(await flagged()).toBe(0);
      });

      it("never counts money that was paid twice as due on both payments", async () => {
        await paidOrder();
        const id = await orderId();
        const [paid] = await db().select().from(payment);
        await db()
          .insert(payment)
          .values({ orderId: id, provider: "test", providerPaymentId: "second", amountCents: 2500, status: "paid", paidAt: paid!.paidAt });
        const [first] = await db().select({ id: ticket.id }).from(ticket);
        // One of two tickets of 1250 goes: of the 5000 that came in, the order keeps 1250.
        const cancel = (amountCents: number) =>
          call(admin, "POST", `/orders/${id}/cancel`, { ticketIds: [first!.id], refund: { amountCents, viaProvider: false } });
        const tooMuch = await cancel(5000);
        expect(await tooMuch.json()).toMatchObject({ code: "refund_too_high", errors: [{ message: "3750" }] });
        const before = await (await call(admin, "GET", `/orders/${id}`)).json();
        expect(before.refundableCents).toBe(2500);
        expect((await cancel(3750)).status).toBe(204);
        expect((await (await call(admin, "GET", `/orders/${id}`)).json()).refundableCents).toBe(0);
      });

      it("flags the order when the provider cannot pay back through Lidmaat", async () => {
        await paidOrder();
        const id = await orderId();
        delete testProvider.refund;
        expect((await cancelAndRefund(id)).status).toBe(204);
        expect(await flagged()).toBe(1);
      });

      it("flags the order when it turns out later that no money went back", async () => {
        await paidOrder();
        const id = await orderId();
        providerRefund.mockRejectedValueOnce(new Error("timed out"));
        await cancelAndRefund(id);
        expect(await flagged()).toBe(0);
        providerFind.mockResolvedValueOnce(null);
        await reconcileRefunds(later(5));
        expect(await detailOf(id)).toMatchObject({ refundableCents: 2500, refunds: [{ status: "failed" }] });
        expect(await flagged()).toBe(1);
      });

      it("notices within a day that a refund that was done came back", async () => {
        await paidOrder();
        const id = await orderId();
        providerRefund.mockResolvedValueOnce({ providerRefundId: "re_1", state: "done" });
        await cancelAndRefund(id);
        providerGet.mockClear();
        await reconcileRefunds(later(60));
        expect(providerGet).not.toHaveBeenCalled();
        providerGet.mockResolvedValueOnce({ providerRefundId: "re_1", state: "failed" });
        await reconcileRefunds(later(25 * 60));
        expect(await detailOf(id)).toMatchObject({ refundableCents: 2500, refunds: [{ status: "failed" }] });
        expect(await flagged()).toBe(1);
      });

      it("leaves the money due when the provider's keys can no longer be read", async () => {
        await paidOrder();
        const id = await orderId();
        await db().insert(paymentProviderAccount).values({ provider: "stripe", mode: "test", enabled: true, credentialsSealed: "a.b.c" });
        await db().update(payment).set({ provider: "stripe" });
        expect((await cancelAndRefund(id)).status).toBe(204);
        expect(await (await call(admin, "GET", `/orders/${id}`)).json()).toMatchObject({
          status: "cancelled",
          payments: [{ refundableCents: 2500 }],
        });
      });
    });

    describe("that cannot be asked any more", () => {
      /** An unanswered refund whose provider fails every check (the account removed, the key changed). */
      async function stuck() {
        const { id, pid } = await refundable();
        providerRefund.mockRejectedValueOnce(new Error("timed out"));
        const { id: refundId } = await (await viaProvider(id, pid)).json();
        providerFind.mockRejectedValue(new Error("no such account"));
        return { id, refundId };
      }
      /** Makes the refund `hours` old, as if the provider had not answered for that long. */
      const age = (refundId: string, hours: number) =>
        db()
          .update(refund)
          .set({ createdAt: new Date(Date.now() - hours * 3_600_000) })
          .where(eq(refund.id, refundId));
      const settle = (cookie: string, id: string, refundId: string, outcome: string) =>
        call(cookie, "POST", `/orders/${id}/refunds/${refundId}/settle`, { outcome });

      it("needs attention after an hour without an answer, and a person settles it as not paid back", async () => {
        const { id, refundId } = await stuck();
        expect(await reconcileRefunds(later(5))).toEqual({ checked: 0, failed: 1 });
        expect(await detailOf(id)).toMatchObject({
          refundableCents: 0,
          refunds: [{ status: "pending", mode: "api", needsAttention: false }],
        });
        // Still for the reconcile job: a person cannot settle it yet.
        expect(await (await settle(admin, id, refundId, "failed")).json()).toMatchObject({ code: "refund_not_stuck" });

        await age(refundId, 2);
        expect(await detailOf(id)).toMatchObject({ refunds: [{ status: "pending", needsAttention: true }] });
        expect((await (await call(admin, "GET", "/orders?attention=true")).json()).orders).toMatchObject([{ id, needsAttention: true }]);

        expect((await settle(await signInAs("box_office"), id, refundId, "failed")).status).toBe(403);
        expect((await settle(admin, id, refundId, "failed")).status).toBe(204);
        expect(await detailOf(id)).toMatchObject({ refundableCents: 2500, refunds: [{ status: "failed", needsAttention: false }] });
        expect((await (await call(admin, "GET", "/orders?attention=true")).json()).total).toBe(0);
        expect((await (await call(admin, "GET", "/audit?group=order")).json()).events).toEqual(
          expect.arrayContaining([expect.objectContaining({ action: "order.refund_settle" })]),
        );
        // Settled: not again, and the reconcile job leaves it alone.
        expect(await (await settle(admin, id, refundId, "done")).json()).toMatchObject({ code: "refund_not_stuck" });
        expect(await reconcileRefunds(later(5))).toEqual({ checked: 0, failed: 0 });
      });

      it("is settled as paid back: the amount is no longer refundable", async () => {
        const { id, refundId } = await stuck();
        await age(refundId, 2);
        expect((await settle(admin, id, refundId, "done")).status).toBe(204);
        expect(await detailOf(id)).toMatchObject({ refundedCents: 2500, refundableCents: 0, refunds: [{ status: "done" }] });
      });

      it("never flags a refund the provider keeps answering about, however old", async () => {
        const { id, pid } = await refundable();
        providerRefund.mockResolvedValueOnce({ providerRefundId: "re_1", state: "pending" });
        const { id: refundId } = await (await viaProvider(id, pid)).json();
        await age(refundId, 48);
        providerGet.mockResolvedValueOnce({ providerRefundId: "re_1", state: "pending" });
        expect(await reconcileRefunds()).toEqual({ checked: 1, failed: 0 });
        expect(await detailOf(id)).toMatchObject({ refunds: [{ status: "pending", needsAttention: false }] });
        expect(await (await settle(admin, id, refundId, "done")).json()).toMatchObject({ code: "refund_not_stuck" });
      });

      it("answers refund_not_found for a refund of another order", async () => {
        const { refundId } = await stuck();
        await age(refundId, 2);
        const other = "019e0000-0000-7000-8000-000000000000";
        expect((await settle(admin, other, refundId, "done")).status).toBe(404);
      });
    });
  });

  it("lets a confirmed order keep its total, and refuses a payment of another order", async () => {
    await paidOrder();
    const id = await orderId();
    const res = await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: await paymentId(), amountCents: 100 });
    expect(await res.json()).toMatchObject({ code: "refund_too_high", errors: [{ message: "0" }] });
    const other = await call(admin, "POST", `/orders/${id}/refunds`, {
      paymentId: "019e0000-0000-7000-8000-000000000000",
      amountCents: 100,
    });
    expect(await other.json()).toMatchObject({ code: "payment_not_found" });
    expect((await call(admin, "POST", `/orders/${id}/refunds`, { paymentId: await paymentId(), amountCents: 0 })).status).toBe(400);
  });

  it("is for orders.refund only", async () => {
    await paidOrder();
    const id = await orderId();
    await call(admin, "POST", `/orders/${id}/cancel`);
    const body = { paymentId: await paymentId(), amountCents: 100 };
    expect((await call(await signInAs("box_office"), "POST", `/orders/${id}/refunds`, body)).status).toBe(403);
    expect((await call(await signInAs("board"), "POST", `/orders/${id}/refunds`, body)).status).toBe(403);
  });
});

describe("POST /performances/{id}/cancel", () => {
  it("cancels a paid order and tells the buyer", async () => {
    await paidOrder();
    const impact = await (await call(admin, "GET", `/performances/${performanceId}/cancel-impact`)).json();
    expect(impact).toMatchObject({ orders: 1, tickets: 2, paidCents: 2500 });
    const res = await call(admin, "POST", `/performances/${performanceId}/cancel`);
    expect(await res.json()).toMatchObject({ orders: 1, dueCents: 0, failed: 0 });
    expect(await db().select().from(order)).toMatchObject([{ status: "cancelled" }]);
    expect(await mails("orderCancelled")).toHaveLength(1);
  });

  it("cancels an order that waits for payment too: its payment is given up and the buyer is told", async () => {
    const token = await placedOrder();
    await startPayment(token, (t) => `/t/${t}`);
    const impact = await (await call(admin, "GET", `/performances/${performanceId}/cancel-impact`)).json();
    expect(impact).toEqual({ orders: 1, tickets: 2, paidCents: 0, canRefundViaProvider: false, passes: 0 });

    const res = await call(admin, "POST", `/performances/${performanceId}/cancel`, { refund: true });
    expect(await res.json()).toEqual({ orders: 1, refundedCents: 0, pendingCents: 0, dueCents: 0, failed: 0 });
    expect(await db().select().from(order)).toMatchObject([{ status: "cancelled" }]);
    expect(await db().select().from(payment)).toMatchObject([{ status: "cancelled" }]);
    expect(await mails("orderCancelled")).toMatchObject([{ toEmail: "jan@example.com" }]);
  });
});

describe("the mail log of an order", () => {
  it("lists the mails about the order and who sent one again", async () => {
    await paidOrder();
    const id = await orderId();
    const [original] = await mails("orderConfirmed");
    expect(original).toMatchObject({ orderId: id, resentFromId: null, sentByUserId: null });
    await call(admin, "POST", `/orders/${id}/resend`, { to: "other@example.com" });
    await call(admin, "POST", `/orders/${id}/cancel`);

    const { mails: listed } = await (await call(admin, "GET", `/orders/${id}`)).json();
    expect(listed).toMatchObject([
      { template: "orderConfirmed", toEmail: "jan@example.com", resentFromId: null, sentBy: null, hasPreview: true },
      { template: "orderConfirmed", toEmail: "other@example.com", resentFromId: original!.id, sentBy: expect.any(String) },
      { template: "orderCancelled", toEmail: "jan@example.com", resentFromId: null },
    ]);
  });

  it("shows a mail again without its secret link", async () => {
    const token = await paidOrder();
    const id = await orderId();
    const [mail] = await mails("orderConfirmed");
    expect(JSON.stringify(mail!.previewData)).not.toContain(token);

    const res = await call(admin, "GET", `/orders/${id}/mails/${mail!.id}/preview`);
    expect(res.status).toBe(200);
    const { subject, html } = await res.json();
    expect(subject).toContain("Peter Pan");
    expect(html).toContain((await db().select().from(order))[0]!.number);
    expect(html).toContain("Jan");
    expect(html).not.toContain(token);
    expect(html).not.toContain("/t/");

    // Only for staff who see orders, and only a mail of this order that kept its data.
    expect((await call(await signInAs("scanner"), "GET", `/orders/${id}/mails/${mail!.id}/preview`)).status).toBe(403);
    expect((await call(admin, "GET", `/orders/019e0000-0000-7000-8000-000000000000/mails/${mail!.id}/preview`)).status).toBe(404);
    await db().update(emailLog).set({ previewData: null });
    expect(await (await call(admin, "GET", `/orders/${id}/mails/${mail!.id}/preview`)).json()).toMatchObject({ code: "mail_not_found" });
  });

  it("forgets mails after two years", async () => {
    await paidOrder();
    const [mail] = await mails("orderConfirmed");
    expect(await deleteOldMailLogs(new Date(Date.now() + 700 * 24 * 3600_000))).toBe(0);
    expect(await deleteOldMailLogs(new Date(mail!.createdAt.getTime() + 731 * 24 * 3600_000))).toBe(1);
    expect(await mails("orderConfirmed")).toHaveLength(0);
  });
});

describe("POST /orders/{id}/resend", () => {
  it("queues the confirmation again, to the buyer or to another address", async () => {
    await paidOrder();
    const id = await orderId();
    const box = await signInAs("box_office");
    expect((await call(box, "POST", `/orders/${id}/resend`, {})).status).toBe(202);
    expect((await call(box, "POST", `/orders/${id}/resend`, { to: " other@example.com " })).status).toBe(202);
    expect((await mails("orderConfirmed")).map((m) => m.toEmail).sort()).toEqual([
      "jan@example.com",
      "jan@example.com",
      "other@example.com",
    ]);
    const logged = await db().select().from(auditLog).where(eq(auditLog.action, "order.mail_resend"));
    expect(logged.map((r) => (r.changes as { recipient: { to: string } }).recipient.to).sort()).toEqual([
      "jan@example.com",
      "other@example.com",
    ]);
    expect((await call(box, "POST", `/orders/${id}/resend`, { to: "not an address" })).status).toBe(400);
    expect((await call(await signInAs("board"), "POST", `/orders/${id}/resend`, {})).status).toBe(403);
  });

  it("refuses an order that is not confirmed, and one made before the secret was kept", async () => {
    await placedOrder();
    const id = await orderId();
    expect(await (await call(admin, "POST", `/orders/${id}/resend`, {})).json()).toMatchObject({ code: "order_not_confirmed" });

    await db().update(order).set({ status: "confirmed" });
    await db().update(order).set({ accessTokenSealed: null });
    expect(await (await call(admin, "POST", `/orders/${id}/resend`, {})).json()).toMatchObject({ code: "mail_unavailable" });
  });
});

describe("failed confirmations", () => {
  const count = async (who = admin) => (await (await call(who, "GET", "/order-mails/failed")).json()).count as number;

  it("counts an order whose last confirmation failed, and sends it again", async () => {
    await paidOrder();
    const id = await orderId();
    expect(await count()).toBe(0);
    await db().update(emailLog).set({ status: "failed", error: "connect ECONNREFUSED" });
    expect(await count()).toBe(1);

    const box = await signInAs("box_office");
    const res = await call(box, "POST", "/order-mails/failed/resend");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ resent: 1, skipped: 0 });
    // A new confirmation after the failed one: nothing left to send.
    expect(await count()).toBe(0);
    const sent = await mails("orderConfirmed");
    expect(sent).toHaveLength(2);
    expect(sent.find((m) => m.status === "queued")).toMatchObject({
      toEmail: "jan@example.com",
      resentFromId: sent.find((m) => m.status === "failed")!.id,
    });
    const logged = await db().select().from(auditLog).where(eq(auditLog.action, "order.mail_resend"));
    expect(logged.map((r) => r.entityId)).toEqual([id]);
    expect((await call(await signInAs("board"), "POST", "/order-mails/failed/resend")).status).toBe(403);
  });

  it("leaves out old failures and orders that are no longer confirmed", async () => {
    await paidOrder();
    await db()
      .update(emailLog)
      .set({ status: "failed", createdAt: new Date(Date.now() - 15 * 24 * 3600_000) });
    expect(await count()).toBe(0);

    await db().update(emailLog).set({ createdAt: new Date() });
    await db().update(order).set({ status: "cancelled" });
    expect(await count()).toBe(0);
    expect(await (await call(admin, "POST", "/order-mails/failed/resend")).json()).toEqual({ resent: 0, skipped: 0 });
  });
});
