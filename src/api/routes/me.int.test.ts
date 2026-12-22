import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/schema";
import { apiCall, resetDatabase, seedOrg, signInAs, stopQueueWhenDone } from "@test/helpers";
import { createApi } from "../app";

describe("me", () => {
  const api = createApi();
  const getMe = (cookie?: string) => apiCall(api, "GET", "/me", { cookie });

  beforeEach(resetDatabase);

  describe("GET /me (requireStaff)", () => {
    it("answers 401 without a session", async () => {
      const res = await getMe();
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "not_signed_in" });
    });

    it("answers 401 for a cookie that is not a valid session", async () => {
      expect((await getMe("better-auth.session_token=forged")).status).toBe(401);
    });

    it("answers 403 for a login without a staff role", async () => {
      const res = await getMe(await signInAs(null));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "not_staff" });
    });

    it("returns the staff member with their permissions", async () => {
      const res = await getMe(await signInAs("box_office"));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        user: { email: "box_office@test.lidmaat" },
        role: { key: "box_office", name: { nl: "Kassa", en: "Box office" } },
        permissions: ["orders.view", "orders.create", "tickets.scan"],
      });
    });
  });

  describe("PATCH /me (requireUser)", () => {
    const patchMe = (body: object, cookie?: string) => apiCall(api, "PATCH", "/me", { cookie, body });

    it("answers 401 without a session", async () => {
      const res = await patchMe({ name: "Someone" });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "not_signed_in" });
    });

    it("lets a login without a staff role change its own name and language (design doc 14 §4)", async () => {
      const cookie = await signInAs(null);
      expect((await patchMe({ name: "Lotte Peeters", locale: "en" }, cookie)).status).toBe(204);
      const [row] = await db().select({ name: user.name, locale: user.locale }).from(user).where(eq(user.email, "nobody@test.lidmaat"));
      expect(row).toEqual({ name: "Lotte Peeters", locale: "en" });
    });

    it("still works for staff", async () => {
      expect((await patchMe({ name: "An Peeters" }, await signInAs("box_office"))).status).toBe(204);
    });
  });
});

describe("two-factor", () => {
  // Whoever can manage accounts or settings is advised to use 2FA (a banner in the admin), but the API does not force it.

  const api = createApi();
  const get = (path: string, cookie: string) => apiCall(api, "GET", path, { cookie });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrg({ defaultLocale: "nl" });
  });
  stopQueueWhenDone();

  describe("two-factor authentication advised", () => {
    it("lets an admin without 2FA in: it is advised, not required", async () => {
      const admin = await signInAs("admin", { twoFactor: false });
      expect((await get("/venues", admin)).status).toBe(200);
      expect((await get("/me", admin)).status).toBe(200);
    });

    it("lets an admin with 2FA in", async () => {
      expect((await get("/venues", await signInAs("admin"))).status).toBe(200);
    });

    it("does not ask it of roles that only look", async () => {
      expect((await get("/audit", await signInAs("board"))).status).toBe(200);
    });
  });
});
