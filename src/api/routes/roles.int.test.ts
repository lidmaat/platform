import { and, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Permission } from "@/core/security/permissions";
import { db } from "@/db";
import { staff, staffInvite, user } from "@/db/schema";
import { auth } from "@/modules/auth";
import { createStaffAccount } from "@/modules/staff";
import { apiCall, PASSWORD, resetDatabase, roleIdOf, seedOrg, signInAs, stopQueueWhenDone } from "@test/helpers";
import { createApi } from "../app";

// The organization's own roles (design doc 05 §6): made and changed with roles.manage, never more than the person changing
// them may do, never their own role, never the admin role.

const api = createApi();
const call = (cookie: string | undefined, method: string, path: string, body?: object) => apiCall(api, method, path, { cookie, body });

type RoleJson = {
  id: string;
  key: string | null;
  name: Record<string, string>;
  permissions: Permission[];
  fixed: boolean;
  members: number;
  invites: number;
};

async function makeRole(cookie: string, name: string, permissions: Permission[]): Promise<string> {
  const res = await call(cookie, "POST", "/roles", { name: { nl: name }, permissions });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** An account with this role, signed in (with 2FA on, as a role that needs it would have). */
async function signInWith(roleId: string, email: string): Promise<string> {
  const { userId } = await createStaffAccount({ email, name: email, password: PASSWORD, roleId });
  const res = await auth().api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  await db().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

const staffIdOf = async (email: string) =>
  (await db().select({ id: staff.id }).from(staff).innerJoin(user, eq(user.id, staff.userId)).where(eq(user.email, email)))[0]!.id;

let admin: string;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg({ defaultLocale: "nl" });
  admin = await signInAs("admin");
});
stopQueueWhenDone();

describe("roles", () => {
  it("lists the starting roles with who has them, for whoever manages the staff", async () => {
    const scanner = await signInAs("scanner");
    expect((await call(await signInAs("board"), "GET", "/roles")).status).toBe(403);
    expect((await call(scanner, "GET", "/roles")).status).toBe(403);
    const res = await call(admin, "GET", "/roles");
    expect(res.status).toBe(200);
    const { roles } = (await res.json()) as { roles: RoleJson[] };
    expect(roles.map((r) => [r.key, r.name.nl, r.fixed, r.members])).toEqual([
      ["admin", "Beheerder", true, 1],
      ["board", "Bestuur", false, 1],
      ["box_office", "Kassa", false, 0],
      ["scanner", "Scanner", false, 1],
    ]);
    expect(roles[0]!.permissions).toContain("roles.manage");
  });

  it("makes a role that works at once, in the audit trail", async () => {
    const id = await makeRole(admin, "Onthaal", ["orders.view", "tickets.scan"]);
    const desk = await signInWith(id, "desk@test.lidmaat");
    expect(await (await call(desk, "GET", "/me")).json()).toMatchObject({
      role: { id, key: null, name: { nl: "Onthaal" } },
      permissions: ["orders.view", "tickets.scan"],
    });
    expect((await call(desk, "GET", "/orders")).status).toBe(200);
    expect((await call(desk, "GET", "/events")).status).toBe(403);

    // A changed role changes what its people may do, at their next request.
    expect((await call(admin, "PATCH", `/roles/${id}`, { permissions: ["orders.view", "events.manage"] })).status).toBe(204);
    expect((await call(desk, "GET", "/events")).status).toBe(200);

    const { events } = (await (await call(admin, "GET", "/audit?group=role")).json()) as { events: { action: string; changes: object }[] };
    expect(events.map((e) => e.action)).toEqual(["role.update", "role.create"]);
    expect(events[0]!.changes).toEqual({
      permissions: { from: ["orders.view", "tickets.scan"], to: ["events.manage", "orders.view"] },
    });
  });

  it("never touches the admin role or your own", async () => {
    const adminRole = await roleIdOf("admin");
    for (const [method, body] of [
      ["PATCH", { permissions: [] }],
      ["DELETE", undefined],
    ] as const) {
      const res = await call(admin, method, `/roles/${adminRole}`, body);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "role_fixed" });
    }
    const keeper = await makeRole(admin, "Rollenbeheer", ["roles.manage", "orders.view"]);
    const own = await signInWith(keeper, "keeper@test.lidmaat");
    const res = await call(own, "PATCH", `/roles/${keeper}`, { permissions: ["roles.manage", "orders.view", "orders.refund"] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "role_own" });
  });

  it("gives and takes only permissions you have yourself", async () => {
    const keeper = await makeRole(admin, "Rollenbeheer", ["roles.manage", "orders.view"]);
    const own = await signInWith(keeper, "keeper@test.lidmaat");

    const tooMuch = await call(own, "POST", "/roles", { name: { nl: "Te veel" }, permissions: ["orders.view", "settings.manage"] });
    expect(tooMuch.status).toBe(403);
    expect(await tooMuch.json()).toMatchObject({ code: "permission_not_yours" });
    const fine = await makeRole(own, "Kijker", ["orders.view"]);

    // A permission you lack stays as it is on a role you change: the board's audit.view.
    const board = await roleIdOf("board");
    const takeAway = await call(own, "PATCH", `/roles/${board}`, { permissions: ["orders.view", "reports.view"] });
    expect(await takeAway.json()).toMatchObject({ code: "permission_not_yours" });
    expect((await call(own, "PATCH", `/roles/${board}`, { name: { nl: "Raad van bestuur" } })).status).toBe(204);
    expect((await call(own, "PATCH", `/roles/${fine}`, { permissions: [] })).status).toBe(204);
  });

  it("removes only a role nobody has and no open invite gives", async () => {
    const id = await makeRole(admin, "Tijdelijk", ["tickets.scan"]);
    const res = await call(admin, "POST", "/staff/invites", { email: "temp@deplanken.be", roleId: id });
    expect(res.status).toBe(201);
    const inUse = await call(admin, "DELETE", `/roles/${id}`);
    expect(inUse.status).toBe(409);
    expect(await inUse.json()).toMatchObject({ code: "role_in_use" });

    const [invite] = await db().select().from(staffInvite);
    expect((await call(admin, "DELETE", `/staff/invites/${invite!.id}`)).status).toBe(204);
    expect((await call(admin, "DELETE", `/roles/${id}`)).status).toBe(204);
    expect((await call(admin, "DELETE", `/roles/${id}`)).status).toBe(404);
  });

  it("needs roles.manage to change roles", async () => {
    const board = await signInAs("board");
    expect((await call(board, "POST", "/roles", { name: { nl: "X" }, permissions: [] })).status).toBe(403);
  });
});

describe("handing out roles", () => {
  it("only gives a role with nothing more than you may do, and leaves people who may do more alone", async () => {
    const lead = await makeRole(admin, "Kassaverantwoordelijke", ["staff.manage", "orders.view", "orders.create", "tickets.scan"]);
    const own = await signInWith(lead, "lead@test.lidmaat");
    await signInAs("board");
    await signInAs("scanner");

    const asAdmin = await call(own, "POST", "/staff/invites", { email: "x@deplanken.be", roleId: await roleIdOf("admin") });
    expect(await asAdmin.json()).toMatchObject({ code: "permission_not_yours" });
    expect((await call(own, "POST", "/staff/invites", { email: "x@deplanken.be", roleId: await roleIdOf("box_office") })).status).toBe(201);

    // The board may see revenue: not for this person to change or remove.
    const boardMember = await staffIdOf("board@test.lidmaat");
    for (const res of [
      await call(own, "PATCH", `/staff/${boardMember}`, { roleId: await roleIdOf("scanner") }),
      await call(own, "DELETE", `/staff/${boardMember}`),
    ]) {
      expect(await res.json()).toMatchObject({ code: "permission_not_yours" });
    }
    expect(
      (await call(own, "PATCH", `/staff/${await staffIdOf("scanner@test.lidmaat")}`, { roleId: await roleIdOf("box_office") })).status,
    ).toBe(204);
  });

  it("revokes only an invite for a role you could have given", async () => {
    const lead = await makeRole(admin, "Kassaverantwoordelijke", ["staff.manage", "orders.view", "orders.create", "tickets.scan"]);
    const own = await signInWith(lead, "lead@test.lidmaat");
    expect((await call(admin, "POST", "/staff/invites", { email: "a@deplanken.be", roleId: await roleIdOf("admin") })).status).toBe(201);
    expect((await call(own, "POST", "/staff/invites", { email: "b@deplanken.be", roleId: await roleIdOf("box_office") })).status).toBe(201);
    const idOf = async (email: string) => (await db().select().from(staffInvite).where(eq(staffInvite.email, email)))[0]!.id;

    const above = await call(own, "DELETE", `/staff/invites/${await idOf("a@deplanken.be")}`);
    expect(above.status).toBe(403);
    expect(await above.json()).toMatchObject({ code: "permission_not_yours" });
    expect((await call(own, "DELETE", `/staff/invites/${await idOf("b@deplanken.be")}`)).status).toBe(204);
    expect((await call(admin, "DELETE", `/staff/invites/${await idOf("a@deplanken.be")}`)).status).toBe(204);
  });

  it("stops the invites of a role's people once the role can no longer invite", async () => {
    const lead = await makeRole(admin, "Uitnodiger", ["staff.manage", "tickets.scan"]);
    const own = await signInWith(lead, "lead@test.lidmaat");
    expect((await call(own, "POST", "/staff/invites", { email: "x@deplanken.be", roleId: await roleIdOf("scanner") })).status).toBe(201);
    expect((await call(admin, "PATCH", `/roles/${lead}`, { permissions: ["tickets.scan"] })).status).toBe(204);
    const open = await db()
      .select()
      .from(staffInvite)
      .where(and(isNull(staffInvite.revokedAt), isNull(staffInvite.acceptedAt)));
    expect(open).toHaveLength(0);
  });
});
