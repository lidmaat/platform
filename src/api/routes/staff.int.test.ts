import { and, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auth } from "@/modules/auth";
import { acceptInvite, changeStaffRole, createStaffAccount, removeStaffAccess } from "@/modules/staff";
import { db } from "@/db";
import { emailLog, role, session, staff, staffInvite, user } from "@/db/schema";
import { type EmailJob, openEmailData } from "@/modules/mail/send";
import { EMAIL_QUEUE, queue } from "@/server/queue";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { DomainError } from "@/core/errors";
import { type StartingRole } from "@/core/security/permissions";
import { apiCall, PASSWORD, resetDatabase, roleIdOf, seedOrg, signInAs, stopQueueWhenDone } from "@test/helpers";
import { createApi } from "../app";

const api = createApi();
const call = (method: string, path: string, options: { cookie?: string; body?: object } = {}) => apiCall(api, method, path, options);

const actorFor = (userId: string) => ({ type: "user" as const, userId, name: "Test", ip: null });

const staffRow = async (email: string) =>
  (
    await db()
      .select({ id: staff.id, role: role.key })
      .from(staff)
      .innerJoin(user, eq(user.id, staff.userId))
      .innerJoin(role, eq(role.id, staff.roleId))
      .where(eq(user.email, email))
  )[0];

/** Invites through the API and returns the token from the queued mail. */
async function invite(admin: string, email: string, key: StartingRole = "box_office"): Promise<string> {
  const res = await call("POST", "/staff/invites", { cookie: admin, body: { email, roleId: await roleIdOf(key) } });
  expect(res.status).toBe(201);
  const logs = await db().select().from(emailLog).where(eq(emailLog.toEmail, email.toLowerCase())).orderBy(emailLog.id);
  const [job] = await (await queue()).findJobs<EmailJob>(EMAIL_QUEUE, { data: { logId: logs.at(-1)!.id } });
  return (openEmailData(job!.data) as { token: string }).token;
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg({ defaultLocale: "nl" });
});
stopQueueWhenDone();

describe("staff", () => {
  it("needs staff.manage", async () => {
    expect((await call("GET", "/staff")).status).toBe(401);
    const res = await call("GET", "/staff", { cookie: await signInAs("board") });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "missing_permission" });
  });

  it("lists everyone with access", async () => {
    const admin = await signInAs("admin");
    await signInAs("scanner");
    const res = await call("GET", "/staff", { cookie: admin });
    expect(res.status).toBe(200);
    const { staff: members } = (await res.json()) as { staff: { email: string; role: { key: string } }[] };
    expect(members.map((m) => [m.email, m.role.key])).toEqual([
      ["admin@test.lidmaat", "admin"],
      ["scanner@test.lidmaat", "scanner"],
    ]);
  });

  it("changes someone else's role, not your own", async () => {
    const admin = await signInAs("admin");
    await signInAs("scanner");
    const scanner = await staffRow("scanner@test.lidmaat");
    expect((await call("PATCH", `/staff/${scanner!.id}`, { cookie: admin, body: { roleId: await roleIdOf("board") } })).status).toBe(204);
    expect((await staffRow("scanner@test.lidmaat"))!.role).toBe("board");

    const self = await staffRow("admin@test.lidmaat");
    const res = await call("PATCH", `/staff/${self!.id}`, { cookie: admin, body: { roleId: await roleIdOf("board") } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "cannot_change_self" });

    const unknown = await call("PATCH", "/staff/01900000-0000-7000-8000-000000000000", {
      cookie: admin,
      body: { roleId: await roleIdOf("board") },
    });
    expect(unknown.status).toBe(404);
  });

  it("never demotes the last admin", async () => {
    await signInAs("admin");
    const only = await staffRow("admin@test.lidmaat");
    // A system actor: a person would need to be an admin themselves, so never the last one.
    await expect(changeStaffRole({ staffId: only!.id, roleId: await roleIdOf("board"), actor: SYSTEM_ACTOR })).rejects.toEqual(
      new DomainError("last_admin"),
    );
  });

  it("checks the actor's own role again inside the transaction", async () => {
    await signInAs("box_office");
    const { userId } = await createStaffAccount({
      email: "x@test.lidmaat",
      name: "X",
      password: PASSWORD,
      roleId: await roleIdOf("board"),
    });
    const target = await staffRow("box_office@test.lidmaat");
    // E.g. demoted by another admin after the request passed its permission check.
    await expect(changeStaffRole({ staffId: target!.id, roleId: await roleIdOf("scanner"), actor: actorFor(userId) })).rejects.toEqual(
      new DomainError("not_allowed"),
    );
  });

  it("keeps an admin when two admins demote each other at the same time", async () => {
    const a = await createStaffAccount({ email: "a@test.lidmaat", name: "A", password: PASSWORD, roleId: await roleIdOf("admin") });
    const b = await createStaffAccount({ email: "b@test.lidmaat", name: "B", password: PASSWORD, roleId: await roleIdOf("admin") });
    const [rowA, rowB] = [await staffRow("a@test.lidmaat"), await staffRow("b@test.lidmaat")];

    // The timing differs per run: repeat so the two transactions really overlap at least once.
    for (let i = 0; i < 20; i++) {
      const results = await Promise.allSettled([
        changeStaffRole({ staffId: rowB!.id, roleId: await roleIdOf("board"), actor: actorFor(a.userId) }),
        changeStaffRole({ staffId: rowA!.id, roleId: await roleIdOf("board"), actor: actorFor(b.userId) }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      // The second one finds its actor demoted already (or no other admin was left).
      const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(["not_allowed", "last_admin"]).toContain((rejected.reason as DomainError).code);
      const roles = [(await staffRow("a@test.lidmaat"))!.role, (await staffRow("b@test.lidmaat"))!.role];
      expect(roles).toContain("admin");
      await db()
        .update(staff)
        .set({ roleId: await roleIdOf("admin") });
    }
  });

  it("removes access and signs the person out, but keeps the login", async () => {
    const admin = await signInAs("admin");
    await signInAs("box_office");
    const member = await staffRow("box_office@test.lidmaat");
    const { id: userId } = (await db().select({ id: user.id }).from(user).where(eq(user.email, "box_office@test.lidmaat")))[0]!;
    expect(await db().select().from(session).where(eq(session.userId, userId))).toHaveLength(1);

    expect((await call("DELETE", `/staff/${member!.id}`, { cookie: admin })).status).toBe(204);
    expect(await staffRow("box_office@test.lidmaat")).toBeUndefined();
    expect(await db().select().from(session).where(eq(session.userId, userId))).toHaveLength(0);
    expect(await db().select().from(user).where(eq(user.id, userId))).toHaveLength(1);

    const self = await staffRow("admin@test.lidmaat");
    expect((await call("DELETE", `/staff/${self!.id}`, { cookie: admin })).status).toBe(409);
  });
});

describe("owner", () => {
  async function twoAdmins() {
    const owner = await signInAs("admin");
    await db().update(staff).set({ isOwner: true });
    const other = await createStaffAccount({ email: "b@test.lidmaat", name: "B", password: PASSWORD, roleId: await roleIdOf("admin") });
    return { owner, other, ownerRow: await staffRow("admin@test.lidmaat"), otherRow: await staffRow("b@test.lidmaat") };
  }

  it("cannot be demoted or removed by another admin", async () => {
    const { ownerRow, other } = await twoAdmins();
    const board = await roleIdOf("board");
    // One at a time: started together, the second could fail before anyone waits for it.
    for (const attempt of [
      () => changeStaffRole({ staffId: ownerRow!.id, roleId: board, actor: actorFor(other.userId) }),
      () => removeStaffAccess({ staffId: ownerRow!.id, actor: actorFor(other.userId) }),
    ]) {
      await expect(attempt()).rejects.toEqual(new DomainError("owner_protected"));
    }
    expect((await staffRow("admin@test.lidmaat"))!.role).toBe("admin");
  });

  it("is handed over by the owner only, to an admin", async () => {
    const { owner, otherRow } = await twoAdmins();
    await signInAs("scanner");
    const scanner = await staffRow("scanner@test.lidmaat");
    const refused = await call("POST", `/staff/${scanner!.id}/ownership`, { cookie: owner });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "owner_must_be_admin" });

    expect((await call("POST", `/staff/${otherRow!.id}/ownership`, { cookie: owner })).status).toBe(204);
    const owners = await db().select({ id: staff.id }).from(staff).where(eq(staff.isOwner, true));
    expect(owners).toEqual([{ id: otherRow!.id }]);

    // The previous owner is an ordinary admin now: handing over again is not theirs to do.
    const again = await call("POST", `/staff/${otherRow!.id}/ownership`, { cookie: owner });
    expect(again.status).toBe(403);
    expect(await again.json()).toMatchObject({ code: "not_owner" });
  });

  it("is shown in the list", async () => {
    const { owner } = await twoAdmins();
    const { staff: members } = (await (await call("GET", "/staff", { cookie: owner })).json()) as {
      staff: { email: string; owner: boolean }[];
    };
    // By name: "B" before "Test admin".
    expect(members.map((m) => [m.email, m.owner])).toEqual([
      ["b@test.lidmaat", false],
      ["admin@test.lidmaat", true],
    ]);
  });

  it("is never more than one (database)", async () => {
    const { otherRow } = await twoAdmins();
    await expect(db().update(staff).set({ isOwner: true }).where(eq(staff.id, otherRow!.id))).rejects.toThrow();
  });
});

describe("invites", () => {
  it("stop working when the admin who sent them loses access or is demoted", async () => {
    const admin = await signInAs("admin");
    const { id: adminId } = (await db().select({ id: user.id }).from(user).where(eq(user.email, "admin@test.lidmaat")))[0]!;
    const other = await createStaffAccount({
      email: "other@test.lidmaat",
      name: "Other",
      password: PASSWORD,
      roleId: await roleIdOf("admin"),
    });
    const own = await invite(admin, "own@test.lidmaat", "admin");
    const kept = await invite(admin, "kept@test.lidmaat");

    // Demoted to the board: may no longer invite.
    await changeStaffRole({
      staffId: (await staffRow("admin@test.lidmaat"))!.id,
      roleId: await roleIdOf("board"),
      actor: actorFor(other.userId),
    });
    for (const token of [own, kept]) {
      const res = await call("POST", `/invites/${token}/accept`, { body: { name: "Me", password: PASSWORD } });
      expect(res.status).toBe(404);
    }
    const rows = await db().select().from(staffInvite).where(eq(staffInvite.invitedByUserId, adminId));
    expect(rows.every((r) => r.revokedAt)).toBe(true);
  });

  it("stop working when the sender may no longer grant the invited role, even with staff.manage left", async () => {
    const admin = await signInAs("admin");
    const other = await createStaffAccount({
      email: "other@test.lidmaat",
      name: "Other",
      password: PASSWORD,
      roleId: await roleIdOf("admin"),
    });
    const own = await invite(admin, "own@test.lidmaat", "admin");
    const [staffOnly] = await db()
      .insert(role)
      .values({ name: { nl: "Personeel" }, permissions: ["staff.manage"] })
      .returning({ id: role.id });

    await changeStaffRole({
      staffId: (await staffRow("admin@test.lidmaat"))!.id,
      roleId: staffOnly!.id,
      actor: actorFor(other.userId),
    });
    // Straight to the module: the accept route's rate limit is shared by every test in this file.
    const accept = acceptInvite(own, { newAccount: { name: "Me", password: PASSWORD }, ip: null });
    await expect(accept).rejects.toMatchObject({ code: "invite_invalid" });
    const [row] = await db().select().from(staffInvite).where(eq(staffInvite.email, "own@test.lidmaat"));
    expect(row!.acceptedAt).toBeNull();
  });

  it("stop working when the sender's login is gone", async () => {
    const admin = await signInAs("admin");
    const token = await invite(admin, "orphan@test.lidmaat");
    await db().update(staffInvite).set({ invitedByUserId: null });
    const accept = acceptInvite(token, { newAccount: { name: "Me", password: PASSWORD }, ip: null });
    await expect(accept).rejects.toMatchObject({ code: "invite_invalid" });
  });

  it("mails a link and lists the invite", async () => {
    const admin = await signInAs("admin");
    const token = await invite(admin, "Jan@DePlanken.be");

    expect(await db().select().from(emailLog)).toMatchObject([{ toEmail: "jan@deplanken.be", template: "staffInvite", locale: "nl" }]);
    const [row] = await db().select().from(staffInvite);
    expect(row!.tokenHash).not.toContain(token);

    const res = await call("GET", "/staff/invites", { cookie: admin });
    expect(await res.json()).toMatchObject({
      invites: [{ email: "jan@deplanken.be", role: { key: "box_office", name: { nl: "Kassa" } }, invitedBy: "Test admin" }],
    });

    const info = await call("GET", `/invites/${token}`);
    expect(await info.json()).toMatchObject({ email: "jan@deplanken.be", role: { key: "box_office" }, hasAccount: false });
  });

  it("refuses someone who already has access", async () => {
    const admin = await signInAs("admin");
    const res = await call("POST", "/staff/invites", {
      cookie: admin,
      body: { email: "ADMIN@test.lidmaat", roleId: await roleIdOf("board") },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "already_staff" });
  });

  it("only keeps the newest link working", async () => {
    const admin = await signInAs("admin");
    const first = await invite(admin, "jan@deplanken.be");
    const second = await invite(admin, "jan@deplanken.be", "scanner");
    expect((await call("GET", `/invites/${first}`)).status).toBe(404);
    expect(await (await call("GET", `/invites/${second}`)).json()).toMatchObject({ role: { key: "scanner" } });
  });

  it("keeps one open invite per address when two come at the same time", async () => {
    const admin = await signInAs("admin");
    const roleId = await roleIdOf("board");
    const send = () => call("POST", "/staff/invites", { cookie: admin, body: { email: "twice@deplanken.be", roleId } });
    const results = await Promise.all([send(), send(), send()]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const open = await db()
      .select()
      .from(staffInvite)
      .where(and(eq(staffInvite.email, "twice@deplanken.be"), isNull(staffInvite.revokedAt)));
    expect(open).toHaveLength(1);
  });

  it("gives one of two accounts for the same address at the same time, the other email_taken", async () => {
    const roleId = await roleIdOf("board");
    const make = () => createStaffAccount({ email: "Same@Test.lidmaat", name: "Same", password: PASSWORD, roleId });
    const results = await Promise.allSettled([make(), make()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected");
    expect((failed as PromiseRejectedResult).reason).toMatchObject({ code: "email_taken" });
  });

  it("creates the account on accept, once", async () => {
    const admin = await signInAs("admin");
    const token = await invite(admin, "jan@deplanken.be");

    const res = await call("POST", `/invites/${token}/accept`, { body: { name: "Jan Claes", password: PASSWORD } });
    expect(res.status).toBe(200);
    expect((await staffRow("jan@deplanken.be"))!.role).toBe("box_office");
    const signIn = await auth().api.signInEmail({ body: { email: "jan@deplanken.be", password: PASSWORD }, asResponse: true });
    expect(signIn.status).toBe(200);

    const again = await call("POST", `/invites/${token}/accept`, { body: { name: "Jan", password: PASSWORD } });
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ code: "invite_invalid" });
    expect(await (await call("GET", "/staff/invites", { cookie: admin })).json()).toEqual({ invites: [] });
  });

  it("refuses half a new account instead of falling back to the session", async () => {
    const admin = await signInAs("admin");
    const token = await invite(admin, "jan@deplanken.be");
    for (const body of [{ name: "Jan" }, { password: PASSWORD }]) {
      const res = await call("POST", `/invites/${token}/accept`, { body });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid_request" });
    }
  });

  it("works 2 days for a role that can hand out access and 7 for other roles", async () => {
    const admin = await signInAs("admin");
    await invite(admin, "new-admin@deplanken.be", "admin");
    await invite(admin, "jan@deplanken.be", "box_office");
    const rows = await db()
      .select({ email: staffInvite.email, expiresAt: staffInvite.expiresAt, createdAt: staffInvite.createdAt })
      .from(staffInvite);
    const days = (email: string) => {
      const row = rows.find((r) => r.email === email)!;
      return Math.round((row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000);
    };
    expect(days("new-admin@deplanken.be")).toBe(2);
    expect(days("jan@deplanken.be")).toBe(7);
  });

  it("lets an existing login accept after signing in as that address", async () => {
    const admin = await signInAs("admin");
    const nobody = await signInAs(null); // nobody@test.lidmaat: a login without access
    const other = await (async () => {
      await createStaffAccount({ email: "other@test.lidmaat", name: "O", password: PASSWORD, roleId: await roleIdOf("scanner") });
      const res = await auth().api.signInEmail({ body: { email: "other@test.lidmaat", password: PASSWORD }, asResponse: true });
      return res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
    })();
    const token = await invite(admin, "nobody@test.lidmaat", "board");
    expect(await (await call("GET", `/invites/${token}`)).json()).toMatchObject({ hasAccount: true });

    // A new account cannot be made for an address that has a login.
    const taken = await call("POST", `/invites/${token}/accept`, { body: { name: "N", password: PASSWORD } });
    expect(await taken.json()).toMatchObject({ code: "email_taken" });
    expect((await call("POST", `/invites/${token}/accept`)).status).toBe(401);
    const wrong = await call("POST", `/invites/${token}/accept`, { cookie: other });
    expect(await wrong.json()).toMatchObject({ code: "wrong_account" });

    expect((await call("POST", `/invites/${token}/accept`, { cookie: nobody })).status).toBe(200);
    expect((await staffRow("nobody@test.lidmaat"))!.role).toBe("board");
  });

  it("does not work after it expired or was revoked", async () => {
    const admin = await signInAs("admin");
    const expired = await invite(admin, "a@deplanken.be");
    await db()
      .update(staffInvite)
      .set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await call("GET", `/invites/${expired}`)).status).toBe(404);

    const revoked = await invite(admin, "b@deplanken.be");
    const [row] = await db().select().from(staffInvite).where(eq(staffInvite.email, "b@deplanken.be"));
    expect((await call("DELETE", `/staff/invites/${row!.id}`, { cookie: admin })).status).toBe(204);
    expect((await call("GET", `/invites/${revoked}`)).status).toBe(404);
    expect((await call("DELETE", `/staff/invites/${row!.id}`, { cookie: admin })).status).toBe(404);
  });

  it("resends with a new link and fresh expiry", async () => {
    const admin = await signInAs("admin");
    const old = await invite(admin, "jan@deplanken.be");
    await db()
      .update(staffInvite)
      .set({ expiresAt: new Date(Date.now() - 1000) });
    const [row] = await db().select().from(staffInvite);

    expect((await call("POST", `/staff/invites/${row!.id}/resend`, { cookie: admin })).status).toBe(204);
    expect((await call("GET", `/invites/${old}`)).status).toBe(404);
    const logs = await db().select().from(emailLog).orderBy(emailLog.id);
    expect(logs).toHaveLength(2);
    const [job] = await (await queue()).findJobs<EmailJob>(EMAIL_QUEUE, { data: { logId: logs.at(-1)!.id } });
    const fresh = (openEmailData(job!.data) as { token: string }).token;
    expect((await call("GET", `/invites/${fresh}`)).status).toBe(200);
  });
});
