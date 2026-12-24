import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { auth } from "@/modules/auth";
import { db } from "@/db";
import { auditLog, staff, user } from "@/db/schema";
import { apiCall, resetDatabase, seedOrg, signInAs, stopQueueWhenDone, roleIdOf } from "@test/helpers";
import { clearOldAuditIps, recordAudit } from "@/modules/audit";

describe("audit module", () => {
  const api = createApi();
  const ORIGIN = "http://localhost:3000";

  function call(method: string, path: string, cookie?: string, body?: object) {
    return api.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        "x-forwarded-for": "203.0.113.7",
        ...(cookie ? { cookie } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  const rows = () => db().select().from(auditLog).orderBy(auditLog.createdAt, auditLog.id);

  beforeEach(async () => {
    await resetDatabase();
    await seedOrg({ brandColor: "#0e5a66" });
  });

  describe("what gets recorded", () => {
    it("settings: only the changed fields, with who and from where", async () => {
      const admin = await signInAs("admin");
      await call("PATCH", "/settings", admin, { name: "De Planken", brandColor: "#123456", websiteUrl: "https://deplanken.be" });
      // Nothing changed: no row.
      await call("PATCH", "/settings", admin, { brandColor: "#123456" });

      const [row] = await rows();
      expect(await rows()).toHaveLength(1);
      expect(row).toMatchObject({
        action: "settings.update",
        actorType: "user",
        actorName: "Test admin",
        entityType: "organization",
        ip: "203.0.113.7",
        changes: { brandColor: { from: "#0e5a66", to: "#123456" }, websiteUrl: { to: "https://deplanken.be" } },
      });
    });

    it("staff: role changes, removal and invites, by email address", async () => {
      const admin = await signInAs("admin");
      await signInAs("board");
      const [board] = await db()
        .select()
        .from(staff)
        .innerJoin(user, eq(user.id, staff.userId))
        .where(eq(user.email, "board@test.lidmaat"));

      await call("PATCH", `/staff/${board!.staff.id}`, admin, { roleId: await roleIdOf("box_office") });
      await call("DELETE", `/staff/${board!.staff.id}`, admin);
      const invite = (await (
        await call("POST", "/staff/invites", admin, { email: "Jan@DePlanken.be", roleId: await roleIdOf("scanner") })
      ).json()) as {
        id: string;
      };
      await call("DELETE", `/staff/invites/${invite.id}`, admin);

      expect((await rows()).map((r) => [r.action, r.entityLabel, r.changes])).toEqual([
        // Role names as they were then: a role can be renamed or removed later.
        ["staff.role_change", "board@test.lidmaat", { role: { from: "Bestuur", to: "Kassa" } }],
        ["staff.access_remove", "board@test.lidmaat", { role: { from: "Kassa" } }],
        ["staff.invite_create", "jan@deplanken.be", { email: { to: "jan@deplanken.be" }, role: { to: "Scanner" } }],
        ["staff.invite_revoke", "jan@deplanken.be", { role: { from: "Scanner" } }],
      ]);
    });

    it("a refused change leaves no row", async () => {
      const admin = await signInAs("admin");
      const [self] = await db().select().from(staff);
      expect((await call("PATCH", `/staff/${self!.id}`, admin, { roleId: await roleIdOf("board") })).status).toBe(409);
      expect(await rows()).toHaveLength(0);
    });

    it("account: a new name and a new password, never the password itself", async () => {
      const admin = await signInAs("admin");
      await call("PATCH", "/me", admin, { name: "An Peeters", locale: "en" });
      await auth().api.changePassword({
        body: { currentPassword: "a-long-enough-password", newPassword: "another-long-password" },
        headers: new Headers({ cookie: admin }),
      });

      const all = await rows();
      expect(all.map((r) => r.action)).toEqual(["account.profile_update", "account.password_change"]);
      expect(all[0]).toMatchObject({ actorName: "An Peeters", changes: { name: { from: "Test admin", to: "An Peeters" } } });
      expect(JSON.stringify(all)).not.toContain("another-long-password");
    });
  });

  describe("audit_log is append-only", () => {
    const actor = { type: "user" as const, userId: null, name: "Someone", ip: "198.51.100.1" };

    it("refuses changes and deletes", async () => {
      await recordAudit(db(), actor, { action: "settings.update", entityType: "organization", changes: { name: { to: "x" } } });
      await expect(db().update(auditLog).set({ actorName: "Someone else" })).rejects.toMatchObject({ cause: { code: "42501" } });
      await expect(db().update(auditLog).set({ ip: "10.0.0.1" })).rejects.toMatchObject({ cause: { code: "42501" } });
      await expect(db().delete(auditLog)).rejects.toMatchObject({ cause: { code: "42501" } });
    });

    it("keeps the name when the account is deleted", async () => {
      await signInAs("admin");
      const [admin] = await db().select().from(user);
      await recordAudit(db(), { ...actor, userId: admin!.id }, { action: "settings.update", entityType: "organization" });
      await db().delete(user).where(eq(user.id, admin!.id));
      expect(await rows()).toMatchObject([{ actorUserId: null, actorName: "Someone" }]);
    });

    it("clears IP addresses after 90 days, nothing else", async () => {
      await recordAudit(db(), actor, { action: "settings.update", entityType: "organization", changes: { name: { to: "old" } } });
      await recordAudit(db(), actor, { action: "settings.update", entityType: "organization", changes: { name: { to: "new" } } });
      // Inserting with an old date is allowed (only UPDATE/DELETE are refused).
      await db().execute(sql`alter table audit_log disable trigger audit_log_append_only`);
      await db()
        .update(auditLog)
        .set({ createdAt: sql`now() - interval '91 days'` })
        .where(sql`${auditLog.changes}->'name'->>'to' = 'old'`);
      await db().execute(sql`alter table audit_log enable trigger audit_log_append_only`);

      expect(await clearOldAuditIps()).toBe(1);
      expect((await rows()).map((r) => [r.changes.name?.to, r.ip])).toEqual([
        ["old", null],
        ["new", "198.51.100.1"],
      ]);
    });
  });

  describe("GET /audit", () => {
    it("is for admins and the board", async () => {
      expect((await call("GET", "/audit")).status).toBe(401);
      expect((await call("GET", "/audit", await signInAs("box_office"))).status).toBe(403);
      expect((await call("GET", "/audit", await signInAs("board"))).status).toBe(200);
    });

    it("refuses a day in a year nobody means", async () => {
      const admin = await signInAs("admin");
      for (const query of ["until=9999-12-31", "from=0027-03-14"]) expect((await call("GET", `/audit?${query}`, admin)).status).toBe(400);
    });

    it("filters by person, kind and day, newest first", async () => {
      const admin = await signInAs("admin");
      await call("PATCH", "/settings", admin, { brandColor: "#111111" });
      await call("POST", "/staff/invites", admin, { email: "jan@deplanken.be", roleId: await roleIdOf("scanner") });
      const [me] = await db().select().from(user);

      const all = (await (await call("GET", "/audit", admin)).json()) as { events: { action: string }[]; total: number };
      expect(all.total).toBe(2);
      expect(all.events.map((e) => e.action)).toEqual(["staff.invite_create", "settings.update"]);

      const staffOnly = (await (await call("GET", "/audit?group=staff", admin)).json()) as { total: number };
      expect(staffOnly.total).toBe(1);
      const mine = (await (await call("GET", `/audit?actor=${me!.id}`, admin)).json()) as { total: number };
      expect(mine.total).toBe(2);
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(new Date());
      expect(((await (await call("GET", `/audit?from=${today}&until=${today}`, admin)).json()) as { total: number }).total).toBe(2);
      expect(((await (await call("GET", "/audit?until=2000-01-01", admin)).json()) as { total: number }).total).toBe(0);
      expect((await call("GET", "/audit?group=nope", admin)).status).toBe(400);
    });
  });
});

describe("audit route", () => {
  const api = createApi();
  const list = (cookie: string) => apiCall(api, "GET", "/audit", { cookie });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrg({ defaultLocale: "nl" });
    await recordAudit(
      db(),
      { type: "user", userId: null, name: "Jan", ip: "203.0.113.7" },
      { action: "settings.update", entityType: "settings" },
    );
  });
  stopQueueWhenDone();

  describe("GET /audit", () => {
    it("gives the IP address to an admin", async () => {
      const res = await list(await signInAs("admin"));
      expect(res.status).toBe(200);
      const { events } = (await res.json()) as { events: { actorName: string; ip: string | null }[] };
      expect(events.find((e) => e.actorName === "Jan")?.ip).toBe("203.0.113.7");
    });

    it("shows the board what happened, but not from which address", async () => {
      const res = await list(await signInAs("board"));
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("Jan");
      expect(body).not.toContain("203.0.113.7");
    });
  });
});
