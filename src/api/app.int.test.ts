import "@/api/app"; // first: registers zod's .openapi before @/seating/layout is evaluated
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { emailLog, order, payment, webhookEvent } from "@/db/schema";
import { checkout, holdSeats } from "@/modules/orders";
import { drain } from "@/server/drain";
import { processState } from "@/server/process-state";
import { CART_EXPIRY_QUEUE, queue, stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";
import { apiDocsMode, createApi } from "./app";

const api = createApi();
const url = (path: string) => `http://localhost:3000/api/v1${path}`;

beforeEach(resetDatabase);
afterAll(stopQueue);

describe("GET /health", () => {
  it("logs failing idle database clients instead of crashing", () => {
    // Without an "error" listener, a dropped idle connection (database restart) ends the process.
    expect(pool().listenerCount("error")).toBeGreaterThan(0);
  });

  it("reports only that it is up to the internet", async () => {
    const res = await api.request(url("/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("shows component detail only to staff who manage settings", async () => {
    const scanner = await api.request(url("/health"), { headers: { cookie: await signInAs("scanner") } });
    expect(await scanner.json()).toEqual({ status: "ok" });
    const admin = await api.request(url("/health"), { headers: { cookie: await signInAs("admin") } });
    expect(await admin.json()).toEqual({ status: "ok", version: "dev", database: "ok", realtime: "idle", worker: "late" });
  });

  it("tells whether the background jobs run, from when one last finished", async () => {
    // No worker runs in the tests: nothing has finished yet.
    const late = await api.request(url("/health/worker"));
    expect(late.status).toBe(503);
    expect(await late.json()).toMatchObject({ code: "worker_late" });

    // As the worker does every minute.
    const boss = await queue();
    await boss.send(CART_EXPIRY_QUEUE, {});
    const [job] = await boss.fetch(CART_EXPIRY_QUEUE);
    await boss.complete(CART_EXPIRY_QUEUE, job!.id);
    const anonymous = await api.request(url("/health/worker"));
    expect(anonymous.status).toBe(200);
    // Counters are for whoever runs the installation, not for the internet.
    expect(await anonymous.json()).toEqual({ worker: "ok" });
    const scanner = await api.request(url("/health/worker"), { headers: { cookie: await signInAs("scanner") } });
    expect(await scanner.json()).toEqual({ worker: "ok" });
    const adminCookie = await signInAs("admin");
    const ok = await api.request(url("/health/worker"), { headers: { cookie: adminCookie } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      worker: "ok",
      lastRunAt: expect.any(String),
      paymentsNeedingAttention: 0,
      failedWebhooksLastDay: 0,
    });
    expect(await (await api.request(url("/health"), { headers: { cookie: adminCookie } })).json()).toMatchObject({ worker: "ok" });
  });

  it("counts payments that need attention and provider messages that failed", async () => {
    const boss = await queue();
    await boss.send(CART_EXPIRY_QUEUE, {});
    const [job] = await boss.fetch(CART_EXPIRY_QUEUE);
    await boss.complete(CART_EXPIRY_QUEUE, job!.id);

    await seedOrg();
    const admin = await signInAs("admin");
    const { performanceId } = await publishedRowEvent(admin);
    const keys = await seatKeysOf(performanceId);
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!, keys[1]!] });
    await checkout({
      token: cart.token!,
      buyer: { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null },
      locale: "nl",
      choices: [],
    });
    const [theOrder] = await db().select({ id: order.id }).from(order);
    await db().insert(payment).values({ orderId: theOrder!.id, provider: "test", amountCents: 2500, status: "paid", paidAt: new Date() });
    await db()
      .update(payment)
      .set({ providerData: sql`${payment.providerData} || '{"needsAttention": true}'::jsonb` });
    await db().insert(webhookEvent).values({ provider: "test", externalId: "evt-failed", payload: {}, error: "boom" });

    const ok = await api.request(url("/health/worker"), { headers: { cookie: admin } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ paymentsNeedingAttention: 1, failedWebhooksLastDay: 1 });
  });

  it("fails when a mail has been waiting too long, and counts the mails that gave up", async () => {
    const boss = await queue();
    await boss.send(CART_EXPIRY_QUEUE, {});
    const [job] = await boss.fetch(CART_EXPIRY_QUEUE);
    await boss.complete(CART_EXPIRY_QUEUE, job!.id);
    const mail = { toEmail: "a@example.org", template: "orderConfirmation", locale: "nl" as const };
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

    await db()
      .insert(emailLog)
      .values([
        { ...mail, status: "queued", createdAt: minutesAgo(1) },
        { ...mail, status: "failed", createdAt: minutesAgo(60) },
        { ...mail, status: "failed", createdAt: minutesAgo(48 * 60) },
      ]);
    const ok = await api.request(url("/health/worker"), { headers: { cookie: await signInAs("admin") } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ mail: "ok", oldestQueuedMailAt: expect.any(String), failedMailsLastDay: 1 });

    await db()
      .insert(emailLog)
      .values({ ...mail, status: "queued", createdAt: minutesAgo(20) });
    const late = await api.request(url("/health/worker"));
    expect(late.status).toBe(503);
    expect(await late.json()).toMatchObject({ code: "mail_late" });
  });
});

describe("shutting down", () => {
  it("turns new requests away with 503 and Retry-After once draining", async () => {
    const state = processState("drain", () => ({ inFlight: 0, closing: false }));
    try {
      expect(await drain()).toBe(0);
      const res = await api.request(url("/health"));
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("5");
      expect(await res.json()).toMatchObject({ code: "shutting_down" });
    } finally {
      state.closing = false;
    }
  });
});

describe("errors", () => {
  it("answers unknown routes with a 404 problem", async () => {
    const res = await api.request(url("/nope"));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toMatchObject({ status: 404, code: "not_found", title: "Not Found" });
  });

  it("gives errors Hono throws itself a stable code", async () => {
    const post = (contentType: string, body: string) =>
      api.request(url("/setup"), { method: "POST", headers: { "content-type": contentType }, body });

    const notJson = await post("text/plain", "hello");
    expect(notJson.status).toBe(415);
    expect(await notJson.json()).toMatchObject({ code: "unsupported_media_type" });

    const malformed = await post("application/json", "{not json");
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: "invalid_request" });
  });

  it("does not echo the requested path", async () => {
    const res = await api.request(url("/<script>alert(1)</script>"));
    expect(await res.text()).not.toContain("script");
  });

  it("refuses request bodies over 100 KB", async () => {
    const res = await api.request(url("/setup"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(200 * 1024) }),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "payload_too_large" });
  });
});

describe("origin check", () => {
  const post = (headers: Record<string, string>) => api.request(url("/nope"), { method: "POST", headers });

  it("refuses a cookie request from another site", async () => {
    const res = await post({ cookie: "better-auth.session_token=abc", origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("refuses a cookie request without an Origin header", async () => {
    const res = await post({ cookie: "better-auth.session_token=abc" });
    expect(res.status).toBe(403);
  });

  it("refuses a request the browser marks as coming from another site", async () => {
    const res = await post({ cookie: "better-auth.session_token=abc", origin: "http://localhost:3000", "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("lets our own origin through", async () => {
    const res = await post({ cookie: "better-auth.session_token=abc", origin: "http://localhost:3000" });
    expect(res.status).toBe(404);
  });

  it("does not apply to a visitor whose only cookie is the language", async () => {
    const res = await post({ cookie: "NEXT_LOCALE=nl" });
    expect(res.status).toBe(404);
  });

  it("applies to the secure session cookie and the 2FA cookies too", async () => {
    expect((await post({ cookie: "NEXT_LOCALE=nl; __Secure-better-auth.session_token=abc" })).status).toBe(403);
    expect((await post({ cookie: "better-auth.two_factor=abc" })).status).toBe(403);
  });

  it("does not apply to requests without cookies (Bearer clients)", async () => {
    const res = await post({ authorization: "Bearer token", origin: "https://platform.example" });
    expect(res.status).toBe(404);
  });
});

describe("API docs switch", () => {
  it.each(["off", "admin"] as const)("hides openapi.json when %s", async (mode) => {
    const res = await createApi({ docs: () => mode }).request(url("/openapi.json"));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });
  });

  it("serves no reference page: that is hosted apart", async () => {
    const res = await createApi({ docs: () => "public" }).request(url("/docs"));
    expect(res.status).toBe(404);
  });

  it("shows docs to admins only when admin", async () => {
    const adminOnly = createApi({ docs: () => "admin" });
    const get = async (cookie: string) => (await adminOnly.request(url("/openapi.json"), { headers: { cookie } })).status;
    expect(await get(await signInAs("box_office"))).toBe(404);
    expect(await get(await signInAs("admin"))).toBe(200);
  });

  it("defaults to public outside production", () => {
    expect(apiDocsMode()).toBe("public");
  });
});

describe("OpenAPI", () => {
  it("documents the routes", async () => {
    const res = await api.request(url("/openapi.json"));
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toContain("/api/v1/health");
  });
});

describe("response headers", () => {
  it("keeps personal data out of caches, but not the health check or the OpenAPI document", async () => {
    expect((await api.request(url("/me"))).headers.get("cache-control")).toBe("no-store");
    expect((await api.request(url("/nope"))).headers.get("cache-control")).toBe("no-store");
    expect((await api.request(url("/health"))).headers.get("cache-control")).toBeNull();
    expect((await api.request(url("/openapi.json"))).headers.get("cache-control")).toBeNull();
  });

  it("sends no CORS headers and answers a preflight like any unknown request", async () => {
    const res = await api.request(url("/me"), {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "GET" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(
      (await api.request(url("/me"), { headers: { origin: "https://evil.example" } })).headers.get("access-control-allow-origin"),
    ).toBeNull();
  });
});

describe("request id", () => {
  it("is in every answer, errors included", async () => {
    const ok = await api.request(url("/health"));
    const unknown = await api.request(url("/no-such-route"));
    expect(ok.headers.get("x-request-id")).toBeTruthy();
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("x-request-id")).toBeTruthy();
    // In the problem too, to quote when reporting it.
    expect(await unknown.json()).toMatchObject({ requestId: unknown.headers.get("x-request-id") });
  });
});
