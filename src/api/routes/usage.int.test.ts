import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { order, orderLine, ticket } from "@/db/schema";
import { apiCall, resetDatabase, seedOrg, signInAs, stopQueueWhenDone, stubEnvForSuite } from "@test/helpers";
import { publishedRowEvent } from "@test/shop";
import { createApi } from "../app";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
const DASHBOARD = "https://lidmaat.be";

stubEnvForSuite({ DASHBOARD_PUBLIC_KEY: `1:${x}`, DASHBOARD_ORIGIN: DASHBOARD });
stopQueueWhenDone();

function token(payload: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "EdDSA", typ: "lidmaat-usage", kid: "1" });
  const body = enc({ iss: DASHBOARD, aud: "http://localhost:3000", scope: "usage", iat: now, exp: now + 60, ...payload });
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
}

describe("GET /usage", () => {
  const api = createApi();
  const get = (authorization?: string) => apiCall(api, "GET", "/usage", { headers: authorization ? { authorization } : {} });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrg();
  });

  it("looks like a missing route without a token, with a wrong one, or with a staff session", async () => {
    expect((await get()).status).toBe(404);
    expect((await get("Bearer nonsense")).status).toBe(404);
    expect((await get(`Bearer ${token({ scope: "login" })}`)).status).toBe(404);
    expect((await apiCall(api, "GET", "/usage", { cookie: await signInAs("admin") })).status).toBe(404);
  });

  it("counts the valid tickets and the different members of the last 12 months", async () => {
    const shop = await publishedRowEvent(await signInAs("admin"));
    const make = async (status: "confirmed" | "cancelled", confirmedAt: Date, email: string) => {
      const [o] = await db()
        .insert(order)
        .values({
          accessTokenHash: randomBytes(32).toString("hex"),
          status,
          confirmedAt,
          buyerFirstName: "A",
          buyerLastName: "B",
          buyerEmail: email,
        })
        .returning({ id: order.id });
      return o!.id;
    };
    const line = async (orderId: string, kind: "ticket" | "membership_fee") => {
      const [l] = await db()
        .insert(orderLine)
        .values({
          orderId,
          kind,
          ...(kind === "ticket" ? { performanceId: shop.performanceId, ticketTypeId: shop.typeIds[0]! } : {}),
          unitPriceCents: 1000,
          totalCents: 1000,
        })
        .returning({ id: orderLine.id });
      return l!.id;
    };
    const tickets = async (lineId: string, n: number, status: "valid" | "cancelled" = "valid") => {
      for (let i = 0; i < n; i++)
        await db()
          .insert(ticket)
          .values({
            orderLineId: lineId,
            performanceId: shop.performanceId,
            ticketTypeId: shop.typeIds[0]!,
            status,
            code: randomBytes(16).toString("hex"),
          });
    };
    const recent = new Date(Date.now() - 30 * 24 * 60 * 60_000);
    const old = new Date(Date.now() - 400 * 24 * 60 * 60_000);
    const a = await make("confirmed", recent, "an@example.org");
    await tickets(await line(a, "ticket"), 3);
    await tickets(await line(a, "ticket"), 1, "cancelled");
    await line(a, "membership_fee");
    const b = await make("confirmed", recent, "AN@example.org"); // the same member, other capitals
    await line(b, "membership_fee");
    const c = await make("confirmed", recent, "bo@example.org");
    await line(c, "membership_fee");
    const oldOrder = await make("confirmed", old, "old@example.org");
    await tickets(await line(oldOrder, "ticket"), 5);
    await line(oldOrder, "membership_fee");
    const cancelled = await make("cancelled", recent, "no@example.org");
    await tickets(await line(cancelled, "ticket"), 2);

    const res = await get(`Bearer ${token()}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ tickets: 3, members: 2, windowDays: 365 });
  });
});
