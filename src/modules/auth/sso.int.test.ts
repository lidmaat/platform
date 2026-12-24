import { generateKeyPairSync, sign } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { auditLog, session, ssoTokenUse } from "@/db/schema";
import { createStaffAccount } from "@/modules/staff";
import { PASSWORD, resetDatabase, roleIdOf, seedOrg, stopQueueWhenDone, stubEnvForSuite } from "@test/helpers";
import { createApi } from "@/api/app";
import { auth } from "./index";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
const DASHBOARD = "https://lidmaat.be";

stubEnvForSuite({ DASHBOARD_PUBLIC_KEY: `1:${x}`, DASHBOARD_ORIGIN: DASHBOARD });
stopQueueWhenDone();

function token(sub: string, extra: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "EdDSA", typ: "lidmaat-sso", kid: "1" });
  const body = enc({
    iss: DASHBOARD,
    aud: "http://localhost:3000",
    sub,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + 60,
    role: "owner",
    email_verified: true,
    ...extra,
  });
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
}

// The dashboard posts a form from its own origin.
const consume = (t: string) =>
  auth().handler(
    new Request("http://localhost:3000/api/auth/sso/consume", {
      method: "POST",
      headers: { origin: DASHBOARD, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: t }),
    }),
  );

let n = 0;
async function staffAccount() {
  const email = `sso${++n}@test.lidmaat`;
  await createStaffAccount({ email, name: "An Peeters", password: PASSWORD, roleId: await roleIdOf("admin") });
  return email;
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg({ defaultLocale: "nl" });
});

describe("dashboard single sign-on", () => {
  it("signs in a staff member and goes to the dashboard", async () => {
    const email = await staffAccount();
    const res = await consume(token(email));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/dashboard");
    expect(res.headers.get("set-cookie")).toContain("session_token");
    expect(await db().select().from(session)).toHaveLength(1);
  });

  it("puts the sign-in in the activity log of this instance", async () => {
    const email = await staffAccount();
    await consume(token(email));
    const rows = await db().select().from(auditLog).where(eq(auditLog.action, "account.sso_sign_in"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "user", entityType: "user", entityLabel: email });
  });

  it("tells a refused person on the login page that it did not work, not why", async () => {
    const res = await consume(token("stranger@example.org"));
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/dashboard/auth/login");
    expect(location.search).toBe("?sso=failed");
    expect(await db().select().from(auditLog).where(eq(auditLog.action, "account.sso_sign_in"))).toHaveLength(0);
  });

  it("works once: the same token is refused the second time", async () => {
    const email = await staffAccount();
    const t = token(email);
    await consume(t);
    const again = await consume(t);
    expect(new URL(again.headers.get("location")!).pathname).toBe("/dashboard/auth/login");
    expect(again.headers.get("set-cookie") ?? "").not.toContain("session_token");
    expect(await db().select().from(session)).toHaveLength(1);
  });

  it("refuses an address that is not staff of this instance", async () => {
    await staffAccount();
    const res = await consume(token("stranger@example.org"));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/dashboard/auth/login");
    expect(await db().select().from(session)).toHaveLength(0);
    // The jti is burned all the same.
    expect(await db().select().from(ssoTokenUse)).toHaveLength(1);
  });

  it("refuses a token meant for another instance", async () => {
    const email = await staffAccount();
    const res = await consume(token(email, { aud: "https://other.lidmaat.app" }));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/dashboard/auth/login");
    expect(await db().select().from(session)).toHaveLength(0);
  });

  it("does not skip the second step of someone with two-factor authentication", async () => {
    const email = await staffAccount();
    const { user } = await import("@/db/schema");
    await db().update(user).set({ twoFactorEnabled: true }).where(eq(user.email, email));
    const res = await consume(token(email));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/dashboard/auth/login");
    expect(await db().select().from(session)).toHaveLength(0);
  });

  it("also works for someone who already has a session cookie here (the dashboard is a trusted origin)", async () => {
    const email = await staffAccount();
    const first = await consume(token(email));
    const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
    const second = await auth().handler(
      new Request("http://localhost:3000/api/auth/sso/consume", {
        method: "POST",
        headers: { origin: DASHBOARD, cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: token(email) }),
      }),
    );
    expect(second.status).toBe(302);
    expect(new URL(second.headers.get("location")!).pathname).toBe("/dashboard");
  });
});

describe("the dashboard origin outside single sign-on", () => {
  async function sessionCookie() {
    const res = await consume(token(await staffAccount()));
    return res.headers.get("set-cookie")!.split(";")[0]!;
  }

  it("is refused by the API for a request with the session cookie", async () => {
    const res = await createApi().request("http://localhost:3000/api/v1/nope", {
      method: "POST",
      headers: { origin: DASHBOARD, cookie: await sessionCookie() },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("is refused by the other sign-in routes", async () => {
    const res = await auth().handler(
      new Request("http://localhost:3000/api/auth/sign-out", {
        method: "POST",
        headers: { origin: DASHBOARD, cookie: await sessionCookie(), "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(403);
  });
});
