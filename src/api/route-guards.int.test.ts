import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDatabase, signInAs } from "@test/helpers";
import { createApi, handleErrors } from "./app";
import { requireStaff, type StaffEnv } from "./middleware";
import { SESSION_MAX_SECONDS } from "@/core/security/permissions";
import { db } from "@/db";
import { session } from "@/db/schema";
import { loadStaffSession } from "../modules/auth/index";

describe("requireStaff", () => {
  // A route that needs a permission, as future routes will use it.
  const app = new Hono<StaffEnv>().get("/events", requireStaff("events.manage"), (c) => c.json({ role: c.get("staff").role }));
  handleErrors(app);

  const getEvents = (cookie: string) => app.request("http://localhost:3000/events", { headers: { cookie } });

  beforeEach(resetDatabase);

  describe("requireStaff(permission)", () => {
    it("lets a role with the permission through", async () => {
      const res = await getEvents(await signInAs("admin"));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ role: { key: "admin" } });
    });

    it.each(["board", "box_office", "scanner"] as const)("refuses %s with 403 missing_permission", async (role) => {
      const res = await getEvents(await signInAs(role));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "missing_permission" });
    });
  });
});

describe("route guards", () => {
  // Every route the OpenAPI document marks as needing a session answers 401 without one.
  // A route added later without requireStaff() fails here. Routes that also
  // work without a session (`{}` among their security options) are left out.

  const api = createApi({ docs: () => "public" });
  const ID = "01900000-0000-7000-8000-000000000000";

  type Operation = { security?: Record<string, string[]>[] };

  async function sessionRoutes(): Promise<[string, string][]> {
    const doc = (await (await api.request("http://localhost:3000/api/v1/openapi.json")).json()) as {
      paths: Record<string, Record<string, Operation>>;
    };
    return Object.entries(doc.paths).flatMap(([route, operations]) =>
      Object.entries(operations)
        .filter(([, op]) => op.security?.some((s) => "Session" in s) && !op.security.some((s) => Object.keys(s).length === 0))
        .map(([method]) => [method.toUpperCase(), route] as [string, string]),
    );
  }

  describe("routes that need a session", async () => {
    const routes = await sessionRoutes();

    it("are found", () => {
      expect(routes.length).toBeGreaterThan(20);
    });

    it.each(routes)("%s %s answers 401 without one", async (method, route) => {
      // Any value for path parameters: the session is checked before anything else.
      const url = `http://localhost:3000${route.replace(/\{[^}]+\}/g, ID)}`;
      const body = ["POST", "PUT", "PATCH"].includes(method) ? "{}" : undefined;
      const res = await api.request(url, { method, body, headers: body ? { "content-type": "application/json" } : {} });
      expect(res.status).toBe(401);
    });
  });
});

describe("staff session", () => {
  beforeEach(resetDatabase);

  describe("loadStaffSession", () => {
    it("returns the user and role for a fresh session", async () => {
      const cookie = await signInAs("admin");
      expect(await loadStaffSession(new Headers({ cookie }))).toMatchObject({ role: { key: "admin" } });
    });

    it("ends a session older than the absolute maximum, however much it was used", async () => {
      const cookie = await signInAs("admin");
      const createdAt = new Date(Date.now() - (SESSION_MAX_SECONDS + 60) * 1000);
      await db().update(session).set({ createdAt });

      expect(await loadStaffSession(new Headers({ cookie }))).toBeNull();
      expect(await db().select().from(session)).toHaveLength(0);
    });
  });
});
