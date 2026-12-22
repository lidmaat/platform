import { ADMIN_ROLE, can, canGrant, isAdminRole, isPowerful, type StaffRole } from "@/core/security/permissions";
import { db, one, type Tx } from "@/db";
import { DomainError } from "@/core/errors";
import { role, session, staff, staffInvite, user } from "@/db/schema";
import { and, asc, count, eq, isNull, ne } from "drizzle-orm";
import { recordAudit } from "@/modules/audit";
import { type Actor } from "@/core/audit";
import { type Locale } from "@/core/locale";
import { forgetTrustedDevices } from "@/modules/auth/hooks";
import { alertAdmins } from "./alerts";
import { findRole, lockActorRole, roleLabel, toStaffRole } from "./roles";

export { createStaffAccount, hashStaffPassword } from "./accounts";

// Staff accounts (design doc 05 §6): the signed-in person's own details and the
// members. Creating a login is in ./accounts.ts, invites in ./invites.ts.

// ---------- Profile ----------

// The signed-in person's own details (account page). Email changes are not possible yet:
// an admin invites the new address instead.

/**
 * `locale: null` = no own language: mails follow the browser or the organization.
 * The name arrives trimmed (the API schema does that). A new name goes in the audit trail; a language choice does not.
 */
export async function updateProfile(userId: string, input: { name?: string; locale?: Locale | null }, actor: Actor): Promise<void> {
  const changes = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
  };
  if (Object.keys(changes).length === 0) return;
  await db().transaction(async (tx) => {
    const [before] = await tx.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId)).for("update");
    await tx.update(user).set(changes).where(eq(user.id, userId));
    if (before && changes.name !== undefined && changes.name !== before.name) {
      await recordAudit(
        tx,
        { ...actor, name: changes.name },
        {
          action: "account.profile_update",
          entityType: "user",
          entityId: userId,
          entityLabel: before.email,
          changes: { name: { from: before.name, to: changes.name } },
        },
      );
    }
  });
}

// ---------- Members ----------

// Staff members: who has access to the admin and with which role (design doc 05 §6).
// Removing access deletes the staff row and every session; the login itself stays
// (decided 2026-11-12), so the person can be invited again later.
// One admin is the owner (decided 2026-11-16): no other admin can demote or
// remove them, so one admin cannot take the organization over from all others. The owner
// can hand it over to another admin.

export type StaffMember = {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  isOwner: boolean;
  twoFactorEnabled: boolean;
  since: Date;
};

export async function listStaff(): Promise<StaffMember[]> {
  const rows = await db()
    .select({
      id: staff.id,
      userId: user.id,
      name: user.name,
      email: user.email,
      role,
      isOwner: staff.isOwner,
      twoFactorEnabled: user.twoFactorEnabled,
      since: staff.createdAt,
    })
    .from(staff)
    .innerJoin(user, eq(user.id, staff.userId))
    .innerJoin(role, eq(role.id, staff.roleId))
    .orderBy(asc(user.name));
  return rows.map((r) => ({ ...r, role: toStaffRole(r.role) }));
}

/**
 * Changes someone's role. Nobody can change their own role, and only to a role (and from a role) with nothing more than
 * the actor may do themselves.
 */
export async function changeStaffRole(input: { staffId: string; roleId: string; actor: Actor }): Promise<void> {
  await db().transaction(async (tx) => {
    const { member, actor } = await lockMember(tx, input.staffId, input.actor);
    if (member.role.id === input.roleId) return;
    const next = await findRole(input.roleId, tx);
    if (!next) throw new DomainError("role_not_found");
    if (member.isOwner) throw new DomainError("owner_protected");
    if (actor && !canGrant(actor, next)) throw new DomainError("permission_not_yours");
    if (isAdminRole(member.role)) await ensureAnotherAdmin(tx, member.id);
    await tx.update(staff).set({ roleId: next.id }).where(eq(staff.id, member.id));
    const revoked = can(next, "staff.manage") ? 0 : await revokeInvitesFrom(tx, member.userId);
    const [from, to] = [await roleLabel(tx, member.role), await roleLabel(tx, next)];
    await recordAudit(tx, input.actor, {
      action: "staff.role_change",
      entityType: "user",
      entityId: member.userId,
      entityLabel: member.email,
      changes: {
        role: { from, to },
        ...(revoked ? { invitesRevoked: { to: revoked } } : {}),
      },
    });
    // Gaining or losing access to settings, staff or roles: the other admins hear about it.
    if (isPowerful(member.role) || isPowerful(next)) {
      await alertAdmins(tx, input.actor, "roleChange", `${member.email}: ${from} → ${to}`);
    }
  });
}

/** Takes away admin access and signs the person out everywhere. The login stays. */
export async function removeStaffAccess(input: { staffId: string; actor: Actor }): Promise<void> {
  await db().transaction(async (tx) => {
    const { member } = await lockMember(tx, input.staffId, input.actor);
    if (member.isOwner) throw new DomainError("owner_protected");
    if (isAdminRole(member.role)) await ensureAnotherAdmin(tx, member.id);
    await tx.delete(staff).where(eq(staff.id, member.id));
    await tx.delete(session).where(eq(session.userId, member.userId));
    await forgetTrustedDevices(member.userId, tx);
    const revoked = await revokeInvitesFrom(tx, member.userId);
    await recordAudit(tx, input.actor, {
      action: "staff.access_remove",
      entityType: "user",
      entityId: member.userId,
      entityLabel: member.email,
      changes: { role: { from: await roleLabel(tx, member.role) }, ...(revoked ? { invitesRevoked: { to: revoked } } : {}) },
    });
  });
}

/** The owner hands ownership to another admin and stays an admin. Only the owner can. */
export async function transferOwnership(input: { staffId: string; actor: Actor }): Promise<void> {
  await db().transaction(async (tx) => {
    const { member } = await lockMember(tx, input.staffId, input.actor);
    const [current] = await tx.select({ id: staff.id, userId: staff.userId }).from(staff).where(eq(staff.isOwner, true));
    if (current?.userId !== input.actor.userId) throw new DomainError("not_owner");
    if (!isAdminRole(member.role)) throw new DomainError("owner_must_be_admin");
    // In this order: the unique index allows one owner at a time.
    await tx.update(staff).set({ isOwner: false }).where(eq(staff.id, current.id));
    await tx.update(staff).set({ isOwner: true }).where(eq(staff.id, member.id));
    await recordAudit(tx, input.actor, {
      action: "staff.owner_transfer",
      entityType: "user",
      entityId: member.userId,
      entityLabel: member.email,
      changes: { owner: { from: false, to: true } },
    });
  });
}

/**
 * Revokes the open invites someone sent, once they may no longer invite. Otherwise a removed
 * admin could come back through an invite they sent to another address of their own.
 */
async function revokeInvitesFrom(tx: Tx, userId: string): Promise<number> {
  const revoked = await tx
    .update(staffInvite)
    .set({ revokedAt: new Date() })
    .where(and(eq(staffInvite.invitedByUserId, userId), isNull(staffInvite.acceptedAt), isNull(staffInvite.revokedAt)))
    .returning({ id: staffInvite.id });
  return revoked.length;
}

async function lockMember(tx: Tx, staffId: string, actorInfo: Actor) {
  // The one lock for every change that can take admin rights away (not the rows: a FOR UPDATE
  // on top would add nothing), roles included (./roles.ts). Accepting an invite and setup only add rows, so they need
  // none. Without this, two admins demoting each other at the same time each still see the other
  // as an admin, and both succeed: no admin left. The actor's own role is read again under it.
  const actor = await lockActorRole(tx, actorInfo, "staff.manage");
  const [row] = await tx
    .select({ id: staff.id, userId: staff.userId, role, isOwner: staff.isOwner, email: user.email })
    .from(staff)
    .innerJoin(user, eq(user.id, staff.userId))
    .innerJoin(role, eq(role.id, staff.roleId))
    .where(eq(staff.id, staffId))
    .for("update", { of: staff });
  if (!row) throw new DomainError("staff_not_found");
  const member = { ...row, role: toStaffRole(row.role) };
  // Nobody locks themselves out; another admin has to do it.
  if (member.userId === actorInfo.userId) throw new DomainError("cannot_change_self");
  // Nor touches someone who may do more than they may.
  if (actor && !canGrant(actor, member.role)) throw new DomainError("permission_not_yours");
  return { member, actor };
}

/** There must always be an admin left. */
async function ensureAnotherAdmin(tx: Tx, exceptStaffId: string) {
  const { admins } = one(
    await tx
      .select({ admins: count() })
      .from(staff)
      .innerJoin(role, eq(role.id, staff.roleId))
      .where(and(eq(role.key, ADMIN_ROLE), ne(staff.id, exceptStaffId))),
  );
  if (admins === 0) throw new DomainError("last_admin");
}
export { createRole, deleteRole, listRoles, updateRole } from "./roles";
export { acceptInvite, createInvite, findInvite, listInvites, resendInvite, revokeInvite } from "./invites";
