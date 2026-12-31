import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { performance } from "@/db/schema";
import { resetDatabase, seedOrg, signInAs, withEnv } from "@test/helpers";
import { publishedRowEvent } from "@test/shop";
import { createApi } from "./app";
import { API_LIMIT, NETWORK_HOLDS, PUBLIC_LIMITS } from "./middleware";
import { ensureSetupCode, forgetSetupCode } from "@/modules/setup";

describe("API request limit", () => {
  // The limit on every API request per client IP is off under NODE_ENV=test (all requests of
  // the other test files share one unknown address). This file runs as development, like
  // src/modules/auth/rate-limit.int.test.ts.

  beforeAll(resetDatabase);

  const api = createApi();
  // Any route will do; one that does not exist needs no database.
  const request = (ip: string) => api.request("http://localhost:3000/api/v1/nope", { headers: { "x-forwarded-for": ip } });

  describe("API request limit per client", () => {
    it("refuses a client above the limit, and only that client", () =>
      withEnv({ NODE_ENV: "development" }, async () => {
        for (let i = 0; i < API_LIMIT.limit; i++) expect((await request("203.0.113.7")).status).toBe(404);
        const refused = await request("203.0.113.7");
        expect(refused.status).toBe(429);
        expect(refused.headers.get("Retry-After")).toBe("60");
        expect(await refused.json()).toMatchObject({ code: "too_many_requests" });
        expect((await request("198.51.100.1")).status).toBe(404);
      }));
  });
});

describe("setup rate limit", () => {
  // The attempt counter lives in the module, so only these tests may use /setup in this file.

  const api = createApi();

  // The reverse proxy sets X-Forwarded-For to the client address (src/server/http.ts).
  const postSetup = (setupCode: string, ip = "203.0.113.7") =>
    api.request("http://localhost:3000/api/v1/setup", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({
        setupCode,
        organization: { name: "X", defaultLocale: "nl" },
        admin: { name: "A", email: "a@example.org", password: "a-long-enough-password" },
      }),
    });

  describe("POST /setup without a setup code", () => {
    // The server makes a code at startup; here there is none until a test asks for one.
    beforeEach(forgetSetupCode);

    it("answers 503 when there is no SETUP_TOKEN and no generated code", async () => {
      const res = await postSetup("ANYTHING");
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: "setup_code_unavailable" });
    });
  });

  describe("POST /setup rate limit", () => {
    it("blocks an IP after 10 wrong codes, even for the right code", async () => {
      await ensureSetupCode();
      for (let i = 0; i < 10; i++) expect((await postSetup("WRONG")).status).toBe(401);

      const blocked = await postSetup((await ensureSetupCode())!);
      expect(blocked.status).toBe(429);
      expect(await blocked.json()).toMatchObject({ code: "too_many_attempts" });
    });

    it("does not block other IPs", async () => {
      expect((await postSetup("WRONG", "198.51.100.1")).status).toBe(401);
    });
  });
});

describe("payment callbacks", () => {
  // Off under NODE_ENV=test like the limit above, so these run as development too.
  const api = createApi();
  const callback = (ip: string) =>
    api.request("http://localhost:3000/api/v1/webhooks/nope", { method: "POST", headers: { "x-forwarded-for": ip }, body: "{}" });
  const other = (ip: string) => api.request("http://localhost:3000/api/v1/nope", { headers: { "x-forwarded-for": ip } });

  it("are not counted against the limit on every request: a busy sale does not refuse genuine ones", () =>
    withEnv({ NODE_ENV: "development" }, async () => {
      for (let i = 0; i < API_LIMIT.limit; i++) await other("192.0.2.10");
      expect((await other("192.0.2.10")).status).toBe(429);
      expect((await callback("192.0.2.10")).status).toBe(400);
    }));

  it("refused ones are limited per address", () =>
    withEnv({ NODE_ENV: "development" }, async () => {
      for (let i = 0; i < PUBLIC_LIMITS.webhookRefused.limit; i++) expect((await callback("192.0.2.20")).status).toBe(400);
      expect((await callback("192.0.2.20")).status).toBe(429);
      expect((await callback("192.0.2.21")).status).toBe(400);
    }));
});

describe("new baskets per network", () => {
  const api = createApi();
  let eventSlug: string;
  let performanceSlug: string;

  beforeAll(async () => {
    await resetDatabase();
    await seedOrg();
    const shop = await publishedRowEvent(await signInAs("admin"));
    eventSlug = shop.eventSlug;
    const [row] = await db().select({ slug: performance.slug }).from(performance).where(eq(performance.id, shop.performanceId));
    performanceSlug = row!.slug;
  });

  const hold = (ip: string, cookie?: string) =>
    api.request("http://localhost:3000/api/v1/cart/seats", {
      method: "POST",
      headers: {
        "x-forwarded-for": ip,
        "content-type": "application/json",
        origin: "http://localhost:3000",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: ["a1"] }),
    });
  const release = (ip: string, cookie: string) =>
    api.request("http://localhost:3000/api/v1/cart/seats/release", {
      method: "POST",
      headers: { "x-forwarded-for": ip, "content-type": "application/json", origin: "http://localhost:3000", cookie },
      body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: ["a1"] }),
    });

  it("refuses a network that keeps starting baskets, and only for a new one", () =>
    withEnv({ NODE_ENV: "development" }, async () => {
      let cookie = "";
      for (let i = 0; i < PUBLIC_LIMITS.newBasket.limit; i++) {
        const res = await hold("198.51.100.30");
        expect(res.status).toBe(200);
        cookie = res.headers.get("set-cookie")!.split(";")[0]!;
        // Give the seat back, so the next basket can take it.
        expect((await release("198.51.100.30", cookie)).status).toBe(200);
      }
      const refused = await hold("198.51.100.30");
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "too_many_requests" });
      // A basket it already has still takes seats; another network starts its own.
      expect((await hold("198.51.100.30", cookie)).status).toBe(200);
      expect((await release("198.51.100.30", cookie)).status).toBe(200);
      expect((await hold("198.51.100.31")).status).toBe(200);
    }));

  it("refuses more tickets than one network may hold over all its baskets", () =>
    withEnv({ NODE_ENV: "development" }, async () => {
      const cap = NETWORK_HOLDS.maxTickets;
      NETWORK_HOLDS.maxTickets = 2;
      try {
        const take = (ip: string, seat: string, cookie?: string) =>
          api.request("http://localhost:3000/api/v1/cart/seats", {
            method: "POST",
            headers: {
              "x-forwarded-for": ip,
              "content-type": "application/json",
              origin: "http://localhost:3000",
              ...(cookie ? { cookie } : {}),
            },
            body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: [seat], allowSingles: true }),
          });
        const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
        const first = await take("198.51.100.40", "a2");
        const second = await take("198.51.100.40", "a3");
        expect([first.status, second.status]).toEqual([200, 200]);

        // A third basket would make three tickets for this network.
        const third = await take("198.51.100.40", "a4");
        expect(third.status).toBe(429);
        expect(await third.json()).toMatchObject({ code: "too_many_held" });
        // Its own basket is not counted against itself (one order's tickets at most), another network is apart.
        expect((await take("198.51.100.40", "a4", cookieOf(first))).status).toBe(200);
        expect((await take("198.51.100.41", "a5")).status).toBe(200);
        // Seats given back free the place: the network holds a2 and a4 now, then only a2.
        const giveBack = (cookie: string, seat: string) =>
          api.request("http://localhost:3000/api/v1/cart/seats/release", {
            method: "POST",
            headers: { "x-forwarded-for": "198.51.100.40", "content-type": "application/json", origin: "http://localhost:3000", cookie },
            body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: [seat] }),
          });
        expect((await giveBack(cookieOf(second), "a3")).status).toBe(200);
        expect((await take("198.51.100.40", "a6")).status).toBe(429);
        expect((await giveBack(cookieOf(first), "a4")).status).toBe(200);
        expect((await take("198.51.100.40", "a6")).status).toBe(200);
      } finally {
        NETWORK_HOLDS.maxTickets = cap;
      }
    }));

  it("treats a cookie that opens no basket as no basket: both limits still apply", () =>
    withEnv({ NODE_ENV: "development" }, async () => {
      const stale = `lidmaat.cart=${"s".repeat(43)}`;
      const take = (ip: string, seat: string, cookie?: string) =>
        api.request("http://localhost:3000/api/v1/cart/seats", {
          method: "POST",
          headers: {
            "x-forwarded-for": ip,
            "content-type": "application/json",
            origin: "http://localhost:3000",
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: [seat], allowSingles: true }),
        });
      const giveBack = (ip: string, cookie: string, seat: string) =>
        api.request("http://localhost:3000/api/v1/cart/seats/release", {
          method: "POST",
          headers: { "x-forwarded-for": ip, "content-type": "application/json", origin: "http://localhost:3000", cookie },
          body: JSON.stringify({ eventSlug, performanceSlug, seatKeys: [seat] }),
        });
      const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

      const cap = NETWORK_HOLDS.maxTickets;
      NETWORK_HOLDS.maxTickets = 2;
      try {
        const first = await take("198.51.100.50", "a3", stale);
        const second = await take("198.51.100.50", "a4", stale);
        expect([first.status, second.status]).toEqual([200, 200]);
        // Each request made a new basket: the network holds two tickets now (the cap is checked before the seat).
        const third = await take("198.51.100.50", "a1", stale);
        expect(third.status).toBe(429);
        expect(await third.json()).toMatchObject({ code: "too_many_held" });
        expect((await giveBack("198.51.100.50", cookieOf(first), "a3")).status).toBe(200);
        expect((await giveBack("198.51.100.50", cookieOf(second), "a4")).status).toBe(200);
      } finally {
        NETWORK_HOLDS.maxTickets = cap;
      }

      for (let i = 0; i < PUBLIC_LIMITS.newBasket.limit; i++) {
        const res = await take("198.51.100.60", "a3");
        expect(res.status).toBe(200);
        expect((await giveBack("198.51.100.60", cookieOf(res), "a3")).status).toBe(200);
      }
      const replayed = await take("198.51.100.60", "a3", stale);
      expect(replayed.status).toBe(429);
      expect(await replayed.json()).toMatchObject({ code: "too_many_requests" });
    }));
});
