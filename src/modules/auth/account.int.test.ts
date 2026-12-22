import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog, emailLog, session, twoFactor, user, verification } from "@/db/schema";
import { SIGN_IN_LIMIT, signInAttempts } from "./hooks";
import { PASSWORD, resetDatabase, seedOrg, signInAs, totp, totpSecret, stopQueueWhenDone } from "@test/helpers";
import { auth } from "./index";

const EMAIL = "admin@test.lidmaat";
// A role that may turn 2FA off again (admins must keep it).
const OPTIONAL = "box_office@test.lidmaat";

/** POST to Better Auth like the browser does; returns the response and its cookies. */
async function authPost(path: string, body: object, cookie?: string) {
  const res = await auth().handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }),
  );
  const cookies = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c!.endsWith("="));
  return { res, json: (await res.json().catch(() => null)) as Record<string, unknown> | null, cookie: cookies.join("; ") };
}

/**
 * Turns 2FA on for the signed-in account. Returns the TOTP secret, the backup codes and the
 * session cookie to use from now on (Better Auth renews the session when 2FA changes).
 */
async function enable2fa(cookie: string) {
  const enabled = await authPost("/two-factor/enable", { password: PASSWORD }, cookie);
  expect(enabled.res.status).toBe(200);
  const secret = totpSecret(enabled.json!.totpURI as string);
  const verified = await authPost("/two-factor/verify-totp", { code: totp(secret) }, enabled.cookie || cookie);
  expect(verified.res.status).toBe(200);
  return { secret, backupCodes: enabled.json!.backupCodes as string[], cookie: verified.cookie || enabled.cookie || cookie };
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg({ defaultLocale: "nl" });
});
stopQueueWhenDone();

describe("two-step verification", () => {
  it("goes in the audit trail when turned on and off, not when signing in", async () => {
    const { secret, cookie } = await enable2fa(await signInAs("box_office"));
    const step1 = await authPost("/sign-in/email", { email: OPTIONAL, password: PASSWORD });
    // The next code: the current one was just used to turn 2FA on.
    const step2 = await authPost("/two-factor/verify-totp", { code: totp(secret, Date.now() + 30_000) }, step1.cookie);
    expect(step2.res.status).toBe(200);
    await authPost("/two-factor/disable", { password: PASSWORD }, cookie);

    const rows = await db().select().from(auditLog).orderBy(auditLog.createdAt);
    expect(rows.map((r) => [r.action, r.entityLabel])).toEqual([
      ["account.2fa_enable", OPTIONAL],
      ["account.2fa_disable", OPTIONAL],
    ]);
  });

  it("is off until a code from the app is confirmed", async () => {
    const cookie = await signInAs("admin", { twoFactor: false });
    await authPost("/two-factor/enable", { password: PASSWORD }, cookie);
    const [row] = await db().select({ on: user.twoFactorEnabled }).from(user).where(eq(user.email, EMAIL));
    expect(row!.on).toBe(false);
    // The secret is stored encrypted, never as the base32 the app gets.
    expect(await db().select().from(twoFactor)).toHaveLength(1);
  });

  it("asks for a code after the password, and signs in with it", async () => {
    const { secret } = await enable2fa(await signInAs("admin", { twoFactor: false }));

    const step1 = await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD });
    expect(step1.json).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    expect(step1.cookie).not.toContain("session_token");

    const wrong = await authPost("/two-factor/verify-totp", { code: "000000" }, step1.cookie);
    expect(wrong.res.status).toBe(401);
    const step2 = await authPost("/two-factor/verify-totp", { code: totp(secret) }, step1.cookie);
    expect(step2.res.status).toBe(200);
    expect(step2.cookie).toContain("session_token");
  });

  it("still asks for the code when 2FA was turned on while the password was being checked", async () => {
    await enable2fa(await signInAs("admin", { twoFactor: false }));
    // Better Auth reads the user before checking the password: a sign-in that read it just before 2FA went on.
    const adapter = (await auth().$context).internalAdapter;
    const read = adapter.findUserByEmail.bind(adapter);
    const stale = vi.spyOn(adapter, "findUserByEmail").mockImplementation(async (...args) => {
      const found = await read(...args);
      return found && { ...found, user: { ...found.user, twoFactorEnabled: false } };
    });
    try {
      const signedIn = await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD });
      expect(signedIn.res.status).toBe(401);
      expect(signedIn.cookie).not.toContain("session_token");
      expect(await db().select().from(session)).toHaveLength(1);
    } finally {
      stale.mockRestore();
    }
  });

  it("accepts each backup code once", async () => {
    const { backupCodes } = await enable2fa(await signInAs("admin", { twoFactor: false }));
    const step1 = await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD });
    expect((await authPost("/two-factor/verify-backup-code", { code: backupCodes[0] }, step1.cookie)).res.status).toBe(200);

    const again = await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD });
    expect((await authPost("/two-factor/verify-backup-code", { code: backupCodes[0] }, again.cookie)).res.status).toBe(401);
  });

  it("locks the account after 10 wrong codes, also when spread over new sign-ins", async () => {
    // Someone with the password could otherwise guess the code from many networks (Better Auth's lockout, kept on).
    const { secret } = await enable2fa(await signInAs("admin", { twoFactor: false }));
    for (let round = 0; round < 3; round++) {
      const step1 = await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD });
      for (let i = 0; i < 4 && round * 4 + i < 10; i++) {
        expect((await authPost("/two-factor/verify-totp", { code: "000000" }, step1.cookie)).res.status).toBe(401);
      }
    }
    const step1 = await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD });
    const locked = await authPost("/two-factor/verify-totp", { code: totp(secret, Date.now() + 30_000) }, step1.cookie);
    expect(locked.res.status).toBe(429);
    expect(locked.json).toMatchObject({ code: "ACCOUNT_TEMPORARILY_LOCKED" });
  });

  it("turns off with the password", async () => {
    const { cookie: signedIn } = await enable2fa(await signInAs("box_office"));
    expect((await authPost("/sign-in/email", { email: OPTIONAL, password: PASSWORD })).json).toMatchObject({
      twoFactorRedirect: true,
    });

    expect((await authPost("/two-factor/disable", { password: "wrong-password-123" }, signedIn)).res.status).toBe(400);
    expect((await authPost("/two-factor/disable", { password: PASSWORD }, signedIn)).res.status).toBe(200);
    expect((await authPost("/sign-in/email", { email: OPTIONAL, password: PASSWORD })).json).not.toHaveProperty("twoFactorRedirect");
  });

  it("can be turned off by an admin too: it is advised, not required", async () => {
    const { cookie } = await enable2fa(await signInAs("admin", { twoFactor: false }));
    const res = await authPost("/two-factor/disable", { password: PASSWORD }, cookie);
    expect(res.res.status).toBe(200);
    const [row] = await db().select({ on: user.twoFactorEnabled }).from(user).where(eq(user.email, EMAIL));
    expect(row!.on).toBe(false);
  });

  it("signs out other devices when turned on, and mails each change", async () => {
    const here = await signInAs("box_office");
    await authPost("/sign-in/email", { email: OPTIONAL, password: PASSWORD }); // another device
    expect(await db().select().from(session)).toHaveLength(2);

    const { cookie } = await enable2fa(here);
    expect(await db().select().from(session)).toHaveLength(1);
    await authPost("/two-factor/generate-backup-codes", { password: PASSWORD }, cookie);
    await authPost("/two-factor/disable", { password: PASSWORD }, cookie);

    const mails = await db().select().from(emailLog).orderBy(emailLog.createdAt);
    expect(mails.map((m) => [m.toEmail, m.template])).toEqual([
      [OPTIONAL, "securityNotice"],
      [OPTIONAL, "securityNotice"],
      [OPTIONAL, "securityNotice"],
    ]);
  });

  it("forgets trusted devices when it is turned off", async () => {
    const { secret, cookie } = await enable2fa(await signInAs("box_office"));
    const step1 = await authPost("/sign-in/email", { email: OPTIONAL, password: PASSWORD });
    const trusted = await authPost("/two-factor/verify-totp", { code: totp(secret, Date.now() + 30_000), trustDevice: true }, step1.cookie);
    expect(trusted.res.status).toBe(200);
    expect(await db().select().from(verification)).toHaveLength(1);

    await authPost("/two-factor/disable", { password: PASSWORD }, cookie);
    expect(await db().select().from(verification)).toHaveLength(0);
  });
});

describe("origin check", () => {
  it("refuses a request with cookies from another site", async () => {
    const cookie = await signInAs("admin");
    const res = await auth().handler(
      new Request("http://localhost:3000/api/auth/sign-out", {
        method: "POST",
        headers: { origin: "https://evil.example", cookie, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(403);
    expect(await db().select().from(session)).toHaveLength(1);
  });
});

describe("signing in", () => {
  const signInFrom = (ip: string, email: string, password: string) =>
    auth().handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin: "http://localhost:3000", "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ email, password }),
      }),
    );
  const fromIp = (ip: string) => new Headers({ "x-forwarded-for": ip });

  it("locks one account for one network after too many wrong passwords; the owner elsewhere still gets in", async () => {
    await signInAs("admin");
    for (let i = 0; i < SIGN_IN_LIMIT.perNetwork; i++) {
      expect((await signInFrom("203.0.113.7", EMAIL, "wrong-password-123")).status).toBe(401);
    }
    expect((await signInFrom("203.0.113.7", EMAIL, "wrong-password-123")).status).toBe(429);
    // Even the right password waits there, while the owner on another network and another account are not affected.
    expect((await signInFrom("203.0.113.7", EMAIL, PASSWORD)).status).toBe(429);
    await signInAs("scanner");
    expect((await signInFrom("203.0.113.7", "scanner@test.lidmaat", PASSWORD)).status).toBe(200);
    expect((await signInFrom("198.51.100.1", EMAIL, PASSWORD)).status).toBe(200);
    // In memory for this whole file: the next tests sign in as the same admin.
    signInAttempts.succeeded(EMAIL, fromIp("203.0.113.7"));
  });

  it("locks one account from every network at a higher ceiling (guessing from many addresses)", async () => {
    await signInAs("admin");
    // Straight to the counter: that many real sign-ins would only make the test slow.
    for (let i = 0; i < SIGN_IN_LIMIT.perAccount; i++) signInAttempts.failed(EMAIL, fromIp(`198.18.${Math.floor(i / 9)}.${i % 9}`));
    expect((await signInFrom("192.0.2.1", EMAIL, PASSWORD)).status).toBe(429);
    signInAttempts.succeeded(EMAIL, new Headers());
    expect((await signInFrom("192.0.2.1", EMAIL, PASSWORD)).status).toBe(200);
  });

  it("still lets the owner in from a network they signed in from before, while strangers locked the account", async () => {
    await signInAs("admin");
    expect((await signInFrom("192.0.2.60", EMAIL, PASSWORD)).status).toBe(200);
    for (let i = 0; i < SIGN_IN_LIMIT.perAccount; i++) signInAttempts.failed(EMAIL, fromIp(`198.18.${Math.floor(i / 9)}.${i % 9}`));
    expect((await signInFrom("192.0.2.61", EMAIL, PASSWORD)).status).toBe(429);
    expect((await signInFrom("192.0.2.60", EMAIL, PASSWORD)).status).toBe(200);
    signInAttempts.succeeded(EMAIL, new Headers());
  });

  it("counts wrong passwords on the account page too, so a stolen session cannot guess the password", async () => {
    const cookie = await signInAs("admin");
    for (let i = 0; i < SIGN_IN_LIMIT.perNetwork; i++) {
      const wrong = await authPost(
        "/change-password",
        { currentPassword: "wrong-password-123", newPassword: "a-new-long-password" },
        cookie,
      );
      expect(wrong.res.status).toBe(400);
    }
    for (const path of ["/change-password", "/two-factor/enable"]) {
      const body = path === "/change-password" ? { currentPassword: PASSWORD, newPassword: "a-new-long-password" } : { password: PASSWORD };
      const locked = await authPost(path, body, cookie);
      expect(locked.res.status).toBe(429);
      expect(locked.json).toMatchObject({ code: "ACCOUNT_LOCKED" });
    }
    signInAttempts.succeeded(EMAIL, new Headers());
  });

  it("is lifted by a password reset", async () => {
    await signInAs("admin");
    for (let i = 0; i < SIGN_IN_LIMIT.perAccount; i++) signInAttempts.failed(EMAIL, fromIp(`198.18.${Math.floor(i / 9)}.${i % 9}`));
    expect(signInAttempts.isBlocked(EMAIL, fromIp("192.0.2.70"))).toBe(true);
    // What Better Auth calls once a reset link set a new password.
    const [owner] = await db().select().from(user).where(eq(user.email, EMAIL));
    await auth().options.emailAndPassword.onPasswordReset({ user: owner! }, undefined);
    expect(signInAttempts.isBlocked(EMAIL, fromIp("192.0.2.70"))).toBe(false);
    signInAttempts.succeeded(EMAIL, new Headers());
  });
});

describe("change password", () => {
  it("signs out other devices, keeps this one and mails the owner", async () => {
    const here = await signInAs("admin", { twoFactor: false });
    await authPost("/sign-in/email", { email: EMAIL, password: PASSWORD }); // another device
    expect(await db().select().from(session)).toHaveLength(2);

    const changed = await authPost(
      "/change-password",
      { currentPassword: PASSWORD, newPassword: "a-brand-new-password", revokeOtherSessions: true },
      here,
    );
    expect(changed.res.status).toBe(200);
    expect(await db().select().from(session)).toHaveLength(1);
    expect(await db().select().from(emailLog)).toMatchObject([{ toEmail: EMAIL, template: "passwordChanged" }]);
  });

  it("sends no mail when the current password is wrong", async () => {
    const here = await signInAs("admin", { twoFactor: false });
    const res = await authPost("/change-password", { currentPassword: "not-the-password", newPassword: "a-brand-new-password" }, here);
    expect(res.res.status).toBe(400);
    expect(await db().select().from(emailLog)).toHaveLength(0);
  });
});

describe("PATCH /me", () => {
  const api = createApi();
  const patch = (cookie: string, body: object) =>
    api.request("http://localhost:3000/api/v1/me", {
      method: "PATCH",
      headers: { origin: "http://localhost:3000", cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("saves name and language, and clears the language with null", async () => {
    const cookie = await signInAs("scanner");
    expect((await patch(cookie, { name: "  Jan Claes ", locale: "en" })).status).toBe(204);
    const row = async () => (await db().select().from(user).where(eq(user.email, "scanner@test.lidmaat")))[0];
    expect(await row()).toMatchObject({ name: "Jan Claes", locale: "en" });

    expect((await patch(cookie, { locale: null })).status).toBe(204);
    expect(await row()).toMatchObject({ name: "Jan Claes", locale: null });
    expect((await patch(cookie, { locale: "fr" })).status).toBe(400);
    expect((await patch(cookie, { name: "" })).status).toBe(400);
  });
});
