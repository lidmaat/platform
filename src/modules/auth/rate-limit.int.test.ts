import { beforeAll, describe, expect, it } from "vitest";
import { resetDatabase, stubEnvForSuite, withEnv, roleIdOf } from "@test/helpers";
import { auth } from "./index";
import { createStaffAccount } from "@/modules/staff";

describe("rate limit", () => {
  // Rate limiting is off under NODE_ENV=test (tests sign in many times). This file runs as
  // development, the way a self-hoster without NODE_ENV would: then it must be on.

  const EMAIL = "staff@test.lidmaat";

  const post = (path: string, body: object, ip: string) =>
    auth().handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: "POST",
        headers: { origin: "http://localhost:3000", "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify(body),
      }),
    );

  const wrongSignIn = (ip: string) => post("/sign-in/email", { email: EMAIL, password: "wrong-password-123" }, ip);

  stubEnvForSuite({ NODE_ENV: "development" });
  beforeAll(async () => {
    await resetDatabase();
    await createStaffAccount({ email: EMAIL, name: "An Peeters", password: "a-long-enough-password", roleId: await roleIdOf("admin") });
  });

  describe("Better Auth rate limit outside production", () => {
    it("blocks a client after 3 sign-in attempts in 10 seconds", async () => {
      for (let i = 0; i < 3; i++) expect((await wrongSignIn("203.0.113.7")).status).toBe(401);
      expect((await wrongSignIn("203.0.113.7")).status).toBe(429);
    });

    it("counts per client IP", async () => {
      expect((await wrongSignIn("198.51.100.1")).status).toBe(401);
    });
  });

  describe("disabled endpoints", () => {
    it("has no generic /update-user (PATCH /api/v1/me is the way to change the name)", async () => {
      const res = await post("/update-user", { name: "x".repeat(10_000), image: "https://evil.example" }, "192.0.2.1");
      expect(res.status).toBe(404);
    });

    it("has no other endpoint that says whether a password is right: only those that count wrong ones", async () => {
      for (const path of ["/verify-password", "/two-factor/get-totp-uri"])
        expect((await post(path, { password: "wrong-password-123" }, "192.0.2.2")).status).toBe(404);
    });
  });
});

describe("secure cookies", () => {
  // Secure cookies follow the scheme of APP_URL, not NODE_ENV: an https instance gets them
  // even when NODE_ENV is not production.

  beforeAll(resetDatabase);

  describe("session cookie", () => {
    it("is a __Secure- cookie when APP_URL is https", () =>
      withEnv({ APP_URL: "https://tickets.example.org" }, async () => {
        const email = "staff@test.lidmaat";
        const password = "a-long-enough-password";
        await createStaffAccount({ email, name: "An Peeters", password, roleId: await roleIdOf("admin") });
        const res = await auth().api.signInEmail({ body: { email, password }, asResponse: true });
        expect(res.ok).toBe(true);
        const session = res.headers.getSetCookie().find((c) => c.includes("session_token="));
        expect(session).toMatch(/^__Secure-better-auth\.session_token=/);
        expect(session).toMatch(/;\s*Secure/i);
      }));
  });
});
