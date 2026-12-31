import { generateKeyPairSync, sign } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { auditLog, session, ssoTokenUse } from "@/db/schema";
import { createStaffAccount } from "@/modules/staff";
import { PASSWORD, resetDatabase, roleIdOf, seedOrg, stopQueueWhenDone, stubEnvForSuite, totp, totpSecret } from "@test/helpers";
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
const consume = (t: string, cookie = "") =>
  auth().handler(
    new Request("http://localhost:3000/api/auth/sso/consume", {
      method: "POST",
      headers: { origin: DASHBOARD, cookie, "content-type": "application/x-www-form-urlencoded" },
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

  describe("of someone with two-step verification", () => {
    const post = async (path: string, body: object, cookie = "") => {
      const res = await auth().handler(
        new Request(`http://localhost:3000/api/auth${path}`, {
          method: "POST",
          headers: { origin: "http://localhost:3000", "content-type": "application/json", cookie },
          body: JSON.stringify(body),
        }),
      );
      return { res, cookie: cookiesOf(res) };
    };
    const cookiesOf = (res: Response) =>
      res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0]!)
        .filter((c) => !c.endsWith("="))
        .join("; ");
    const ssoEvents = () => db().select().from(auditLog).where(eq(auditLog.action, "account.sso_sign_in"));

    /** An account with it on, signed out everywhere. The code is the next one: the current one was used to turn it on. */
    async function accountWithCodes() {
      const email = await staffAccount();
      const { cookie } = await post("/sign-in/email", { email, password: PASSWORD });
      const enabled = await post("/two-factor/enable", { password: PASSWORD }, cookie);
      const secret = totpSecret(((await enabled.res.json()) as { totpURI: string }).totpURI);
      await post("/two-factor/verify-totp", { code: totp(secret) }, enabled.cookie || cookie);
      await db().delete(session);
      return { email, code: () => totp(secret, Date.now() + 30_000) };
    }

    it("goes to the code screen, with no session before the code is right", async () => {
      const { email, code } = await accountWithCodes();
      const res = await consume(token(email));
      const location = new URL(res.headers.get("location")!);
      expect(location.pathname + location.search).toBe("/dashboard/auth/login?step=code");
      expect(cookiesOf(res)).not.toContain("session_token");
      expect(await db().select().from(session)).toHaveLength(0);

      const wrong = await post("/two-factor/verify-totp", { code: "000000" }, cookiesOf(res));
      expect(wrong.res.status).toBe(401);
      expect(await db().select().from(session)).toHaveLength(0);
      expect(await ssoEvents()).toHaveLength(0);

      const right = await post("/two-factor/verify-totp", { code: code() }, cookiesOf(res));
      expect(right.res.status).toBe(200);
      expect(right.cookie).toContain("session_token");
      expect(await db().select().from(session)).toHaveLength(1);
      expect(await ssoEvents()).toMatchObject([{ entityLabel: email }]);
      // The code screen works once.
      expect((await post("/two-factor/verify-totp", { code: code() }, cookiesOf(res))).res.status).toBe(401);
    });

    it("stops after too many wrong codes, like after a password", async () => {
      const { email, code } = await accountWithCodes();
      const cookie = cookiesOf(await consume(token(email)));
      for (let i = 0; i < 6; i++) await post("/two-factor/verify-totp", { code: "000000" }, cookie);
      expect((await post("/two-factor/verify-totp", { code: code() }, cookie)).res.status).not.toBe(200);
      expect(await db().select().from(session)).toHaveLength(0);
    });

    it("lets go of the session of somebody else in this browser", async () => {
      const other = cookiesOf(await consume(token(await staffAccount())));
      const { email } = await accountWithCodes();
      const res = await consume(token(email), other);
      expect(res.headers.getSetCookie().some((c) => /session_token=;/.test(c))).toBe(true);
    });

    it("works once: the same token is refused the second time", async () => {
      const { email } = await accountWithCodes();
      const t = token(email);
      await consume(t);
      const again = await consume(t);
      expect(new URL(again.headers.get("location")!).search).toBe("?sso=failed");
      expect(cookiesOf(again)).toBe("");
    });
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
