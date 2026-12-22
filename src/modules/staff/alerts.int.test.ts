import "@/api/app";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type Actor } from "@/core/audit";
import { db } from "@/db";
import { emailLog, staff, user } from "@/db/schema";
import { saveProvider } from "@/modules/payments";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, roleIdOf, seedOrg, signInAs } from "@test/helpers";
import { alertAdminsTwoFactorOff } from "./alerts";
import { changeStaffRole } from "./index";
import { createInvite } from "./invites";
import { updateRole } from "./roles";

// Two-factor sign-in is advised, not forced: the other admins hear about the changes an intruder would make first.

let actor: Actor;
const alerts = () =>
  db()
    .select({ to: emailLog.toEmail, data: emailLog.previewData })
    .from(emailLog)
    .where(eq(emailLog.template, "adminAlert"))
    .then((rows) => rows.map((r) => r.to).sort());

async function userOf(email: string) {
  const [row] = await db().select({ id: user.id, name: user.name }).from(user).where(eq(user.email, email));
  return row!;
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  await signInAs("admin");
  await signInAs("admin", { email: "second@test.lidmaat" });
  await signInAs("scanner");
  const me = await userOf("admin@test.lidmaat");
  actor = { type: "user", userId: me.id, name: me.name, ip: null };
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("alertAdmins", () => {
  it("tells the other admins (not the actor, not a scanner) about new payment keys", async () => {
    await saveProvider("stripe", { mode: "test", enabled: false, settings: { apiKey: "sk_test_one" } }, actor);
    expect(await alerts()).toEqual(["second@test.lidmaat"]);
    // Saving the same again changes nothing, and tells nobody.
    await saveProvider("stripe", { mode: "test", enabled: false, settings: {} }, actor);
    expect(await alerts()).toHaveLength(1);
  });

  it("tells them when someone gets or loses a powerful role, not for a change between plain roles", async () => {
    const [scanner] = await db()
      .select({ id: staff.id })
      .from(staff)
      .innerJoin(user, eq(user.id, staff.userId))
      .where(eq(user.email, "scanner@test.lidmaat"));
    await changeStaffRole({ staffId: scanner!.id, roleId: await roleIdOf("box_office"), actor });
    expect(await alerts()).toEqual([]);
    await changeStaffRole({ staffId: scanner!.id, roleId: await roleIdOf("admin"), actor });
    // The new admin hears it too: from now on they are one of those told.
    expect(await alerts()).toEqual(["scanner@test.lidmaat", "second@test.lidmaat"]);
  });

  it("tells them when a role gains or loses a powerful permission, not for other edits", async () => {
    // Editing the scanner's role gives every scanner the permission at once: as much as changing their role.
    const scannerRole = await roleIdOf("scanner");
    await updateRole(scannerRole, { permissions: ["tickets.scan", "orders.view"] }, actor);
    expect(await alerts()).toEqual([]);
    await updateRole(scannerRole, { permissions: ["tickets.scan", "orders.view", "staff.manage"] }, actor);
    // The scanner can hand out access now, so they are told too.
    expect(await alerts()).toEqual(["scanner@test.lidmaat", "second@test.lidmaat"]);
    await updateRole(scannerRole, { permissions: ["tickets.scan"] }, actor);
    expect(await alerts()).toEqual(["scanner@test.lidmaat", "second@test.lidmaat", "second@test.lidmaat"]);
  });

  it("tells them about an invite for a powerful role only", async () => {
    const inviter = { id: actor.userId!, name: actor.name! };
    await createInvite({ email: "door@example.org", roleId: await roleIdOf("scanner"), inviter, actor });
    expect(await alerts()).toEqual([]);
    await createInvite({ email: "boss@example.org", roleId: await roleIdOf("admin"), inviter, actor });
    expect(await alerts()).toEqual(["second@test.lidmaat"]);
  });

  it("tells them when an admin turns 2FA off, not when a scanner does", async () => {
    const scanner = await userOf("scanner@test.lidmaat");
    await alertAdminsTwoFactorOff({ type: "user", userId: scanner.id, name: scanner.name, ip: null });
    expect(await alerts()).toEqual([]);
    await alertAdminsTwoFactorOff(actor);
    expect(await alerts()).toEqual(["second@test.lidmaat"]);
  });
});
