import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "@/api/app";
import { NETWORK_HOLDS } from "@/api/middleware";
import { DEFAULT_SEAT_HOLD_MINUTES } from "@/core/orders";
import { db } from "@/db";
import { order, payment, webhookEvent } from "@/db/schema";
import { testProvider } from "@/modules/payments/providers/test";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs, withEnv } from "@test/helpers";
import { publishedRowEvent } from "@test/shop";

// Paying over HTTP: starting a payment with the order's secret, the provider's callback, and the
// test provider's screen (which never exists in production).

const api = createApi();
const ORIGIN = "http://localhost:3000";
let eventSlug: string;
let performanceSlug: string;
// Required in production (src/env.ts); never used here.
const PRODUCTION = { NODE_ENV: "production", SMTP_URL: "smtp://localhost:2525", MAIL_FROM: "test@lidmaat.test" };

const send = (method: string, path: string, options: { cookie?: string; body?: object } = {}) =>
  api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
const cookieOf = (res: Response) => /lidmaat\.cart=[^;]+/.exec(res.headers.get("set-cookie") ?? "")?.[0];

/** An order waiting for payment, placed like a buyer does; gives its secret. */
async function placedOrder(): Promise<string> {
  const keys = ["a1", "a2"];
  const held = await send("POST", "/cart/seats", { body: { eventSlug, performanceSlug, seatKeys: keys } });
  const cookie = cookieOf(held)!;
  const res = await send("POST", "/checkout", {
    cookie,
    body: {
      buyer: { firstName: "Jan", lastName: "Peeters", email: "jan@example.com" },
      locale: "nl",
      termsAccepted: true,
      choices: [],
    },
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  const shop = await publishedRowEvent(await signInAs("admin"));
  eventSlug = shop.eventSlug;
  const [p] = await db().query.performance.findMany({ where: (t) => eq(t.id, shop.performanceId) });
  performanceSlug = p!.slug;
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("POST /orders/{token}/payments", () => {
  it("starts a payment and answers the same one a second time", async () => {
    const token = await placedOrder();
    const first = await send("POST", `/orders/${token}/payments`);
    expect(first.status).toBe(200);
    const body = (await first.json()) as { status: string; checkoutUrl: string; qrPayload: string | null; expiresAt: string };
    expect(body).toMatchObject({ status: "pending", checkoutUrl: expect.stringMatching(/^\/pay\/test\/test_/), qrPayload: null });
    expect(await (await send("POST", `/orders/${token}/payments`)).json()).toEqual(body);
    expect(await db().select().from(payment)).toHaveLength(1);
  });

  it("refuses an unknown order and a malformed secret", async () => {
    const unknown = await send("POST", `/orders/${"x".repeat(43)}/payments`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "order_not_found" });
    expect((await send("POST", "/orders/short/payments")).status).toBe(400);
  });

  it("says online payment is not set up where the test provider may not run", async () => {
    const token = await placedOrder();
    await withEnv(PRODUCTION, async () => {
      const res = await send("POST", `/orders/${token}/payments`);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: "payments_unavailable" });
    });
  });

  it("keeps counting the order's seats against its network until the payment's hold ends", async () => {
    const saved = { ...NETWORK_HOLDS };
    Object.assign(NETWORK_HOLDS, { maxTickets: 2, inTests: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const ip = "198.51.100.70";
      const hold = (seat: string, cookie?: string) =>
        api.request(`${ORIGIN}/api/v1/cart/seats`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip, ...(cookie ? { cookie } : {}) },
          body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: [seat], allowSingles: true }),
        });
      const first = await hold("a1");
      const cookie = cookieOf(first)!;
      expect((await hold("a2", cookie)).status).toBe(200);
      const placed = await api.request(`${ORIGIN}/api/v1/checkout`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip, cookie },
        body: JSON.stringify({
          buyer: { firstName: "Jan", lastName: "Peeters", email: "jan@example.com" },
          locale: "nl",
          termsAccepted: true,
          choices: [],
        }),
      });
      const { token } = (await placed.json()) as { token: string };
      expect((await send("POST", `/orders/${token}/payments`)).status).toBe(200);

      // Past the basket's own time, within the payment's: a1 and a2 are still held for this network.
      vi.setSystemTime(Date.now() + (DEFAULT_SEAT_HOLD_MINUTES + 2) * 60_000);
      const over = await hold("a5");
      expect(over.status).toBe(429);
      expect(await over.json()).toMatchObject({ code: "too_many_held" });
    } finally {
      vi.useRealTimers();
      Object.assign(NETWORK_HOLDS, saved);
    }
  });
});

describe("the provider's callback", () => {
  it("confirms the order through a callback, once", async () => {
    const token = await placedOrder();
    await send("POST", `/orders/${token}/payments`);
    const [p] = await db().select().from(payment);
    // The "bank" decides, the callback only says there is news.
    expect((await send("POST", `/test-payments/${p!.providerPaymentId}/paid`)).status).toBe(200);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "confirmed" });

    const again = await send("POST", "/webhooks/test", { body: { providerPaymentId: p!.providerPaymentId } });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ result: "processed" });
  });

  it("refuses callbacks from unknown providers and unreadable ones", async () => {
    const unknown = await send("POST", "/webhooks/nope", { body: {} });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ code: "webhook_invalid" });
    expect((await send("POST", "/webhooks/test", { body: { nothing: true } })).status).toBe(400);
  });

  it("has no test screen and no test callback in production", async () => {
    await withEnv(PRODUCTION, async () => {
      expect((await send("POST", "/test-payments/test_x/paid")).status).toBe(404);
      expect((await send("POST", "/webhooks/test", { body: { providerPaymentId: "test_x" } })).status).toBe(400);
    });
  });

  it("answers 200 ignored for a genuine message about a payment it does not know, and keeps nothing", async () => {
    const res = await send("POST", "/webhooks/test", { body: { providerPaymentId: "test_nope" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "ignored" });
    expect(await db().select().from(webhookEvent)).toHaveLength(0);
  });
});

describe("POST /orders/{token}/payments/refresh", () => {
  it("asks the provider again about the open payment (a missed webhook) and applies what it says", async () => {
    const token = await placedOrder();
    await send("POST", `/orders/${token}/payments`);
    const [p] = await db().select().from(payment);
    // The webhook was lost; the "bank" already decided paid:
    await db()
      .update(payment)
      .set({ providerData: sql`${payment.providerData} || '{"testState":"paid"}'::jsonb` })
      .where(eq(payment.id, p!.id));
    const res = await send("POST", `/orders/${token}/payments/refresh`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "paid" });
    expect((await db().select().from(order))[0]).toMatchObject({ status: "confirmed" });
    expect((await db().select().from(payment))[0]).toMatchObject({ status: "paid", providerSettledAt: expect.any(Date) });
  });

  it("refuses an unknown order; a provider that is down answers 502 and changes nothing", async () => {
    const unknown = await send("POST", `/orders/${"x".repeat(43)}/payments/refresh`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "order_not_found" });

    const token = await placedOrder();
    await send("POST", `/orders/${token}/payments`);
    const spy = vi.spyOn(testProvider, "getStatus").mockRejectedValueOnce(new Error("down"));
    try {
      const res = await send("POST", `/orders/${token}/payments/refresh`);
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ code: "payment_provider_error" });
    } finally {
      spy.mockRestore();
    }
    expect((await db().select().from(order))[0]).toMatchObject({ status: "pending_payment" });
    expect((await db().select().from(payment))[0]).toMatchObject({ status: "pending" });
  });
});
