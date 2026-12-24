import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { type Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import {
  can,
  canGrant,
  isAdminRole,
  type Permission,
  POWERFUL,
  rolePermissions,
  STARTING_ROLES,
  type StaffRole,
  type StartingRole,
  startingPermissions,
} from "@/core/security/permissions";
import { type LocalizedText, resolveText } from "@/core/text";
import { ADVISORY_LOCKS, advisoryLock, db, one, type Reader, type Tx } from "@/db";
import { role, staff, staffInvite } from "@/db/schema";
import { recordAudit } from "@/modules/audit";
import { getRegional } from "@/modules/organization";
import { alertAdmins } from "./alerts";

// The organization's roles (design doc 05 §6, decided 2026-11-14): a name and the permissions that go with it. Needs
// roles.manage. Nobody hands out more than they have: a role gets only permissions the person changing it has, nobody
// changes or removes their own role, and the admin role (every permission) stays as it is. Everything in the audit trail.

export type RoleRow = typeof role.$inferSelect;

/** A stored role as the code uses it (the admin with every permission). */
export const toStaffRole = (row: Pick<RoleRow, "id" | "key" | "name" | "permissions">): StaffRole => ({
  id: row.id,
  key: row.key,
  name: row.name,
  permissions: rolePermissions(row.key, row.permissions),
});

export type RoleSummary = StaffRole & {
  /** The admin role: every permission, cannot be changed or removed. */
  fixed: boolean;
  /** How many staff have it. */
  members: number;
  /** How many open invites give it. */
  invites: number;
};

/** Every role, the starting ones first (in the order they were made), then the organization's own. */
export async function listRoles(q: Reader = db()): Promise<RoleSummary[]> {
  const [rows, members, invites] = await Promise.all([
    q.select().from(role).orderBy(asc(role.createdAt), asc(role.id)),
    q.select({ roleId: staff.roleId, n: count() }).from(staff).groupBy(staff.roleId),
    q
      .select({ roleId: staffInvite.roleId, n: count() })
      .from(staffInvite)
      .where(and(isNull(staffInvite.acceptedAt), isNull(staffInvite.revokedAt)))
      .groupBy(staffInvite.roleId),
  ]);
  const memberCount = new Map(members.map((m) => [m.roleId, m.n]));
  const inviteCount = new Map(invites.map((m) => [m.roleId, m.n]));
  return rows.map((r) => ({
    ...toStaffRole(r),
    fixed: isAdminRole(r),
    members: memberCount.get(r.id) ?? 0,
    invites: inviteCount.get(r.id) ?? 0,
  }));
}

export async function findRole(id: string, q: Reader = db()): Promise<StaffRole | null> {
  const [row] = await q.select().from(role).where(eq(role.id, id));
  return row ? toStaffRole(row) : null;
}

/** A starting role by its key (`admin`, `board`, ...): for setup, the demo data and tests. */
export async function findRoleByKey(key: string, q: Reader = db()): Promise<StaffRole> {
  const [row] = await q.select().from(role).where(eq(role.key, key));
  if (!row) throw new Error(`starting role ${key} is missing (migration 0031_roles)`);
  return toStaffRole(row);
}

/** A role's name for the audit trail, in the organization's language: as it was then (a role can be renamed or removed). */
export async function roleLabel(q: Reader, r: Pick<StaffRole, "name">): Promise<string> {
  const { defaultLocale } = await getRegional(q);
  return resolveText(r.name, defaultLocale, defaultLocale);
}

/**
 * The actor's own role, read again under the lock (the request was checked before, but their role may have changed
 * since). Throws `not_allowed` when they lost the permission.
 */
export async function lockActorRole(tx: Tx, actor: Actor, permission: Permission): Promise<StaffRole | null> {
  await advisoryLock(tx, ADVISORY_LOCKS.staffRoles);
  if (!actor.userId) return null;
  const [row] = await tx.select({ role }).from(staff).innerJoin(role, eq(role.id, staff.roleId)).where(eq(staff.userId, actor.userId));
  const own = row ? toStaffRole(row.role) : null;
  if (!own || !can(own, permission)) throw new DomainError("not_allowed");
  return own;
}

/** Changing a role's permissions: only those the actor has may come or go. */
function checkGrant(actor: StaffRole | null, from: readonly Permission[], to: readonly Permission[]) {
  if (!actor) return;
  const changed = [...from.filter((p) => !to.includes(p)), ...to.filter((p) => !from.includes(p))];
  if (!canGrant(actor, { permissions: changed })) throw new DomainError("permission_not_yours");
}

export type RoleInput = { name: LocalizedText; permissions: Permission[] };

export async function createRole(input: RoleInput, actor: Actor): Promise<StaffRole> {
  return db().transaction(async (tx) => {
    const own = await lockActorRole(tx, actor, "roles.manage");
    checkGrant(own, [], input.permissions);
    const row = one(
      await tx
        .insert(role)
        .values({ name: input.name, permissions: rolePermissions(null, input.permissions) })
        .returning(),
    );
    await recordAudit(tx, actor, {
      action: "role.create",
      entityType: "role",
      entityId: row.id,
      entityLabel: await roleLabel(tx, row),
      changes: { name: { to: row.name }, permissions: { to: row.permissions } },
    });
    return toStaffRole(row);
  });
}

async function lockRole(tx: Tx, id: string, own: StaffRole | null): Promise<RoleRow> {
  const [row] = await tx.select().from(role).where(eq(role.id, id)).for("update");
  if (!row) throw new DomainError("role_not_found");
  if (isAdminRole(row)) throw new DomainError("role_fixed");
  if (own?.id === row.id) throw new DomainError("role_own");
  return row;
}

export async function updateRole(id: string, input: Partial<RoleInput>, actor: Actor): Promise<StaffRole> {
  return db().transaction(async (tx) => {
    const own = await lockActorRole(tx, actor, "roles.manage");
    const current = await lockRole(tx, id, own);
    const before = toStaffRole(current);
    const permissions = input.permissions ? rolePermissions(null, input.permissions) : before.permissions;
    checkGrant(own, before.permissions, permissions);
    const row = one(
      await tx
        .update(role)
        .set({ ...(input.name && { name: input.name }), permissions: [...permissions] })
        .where(eq(role.id, id))
        .returning(),
    );
    // Who can no longer invite: their open invites stop working (as when someone's own role changes).
    const revoked = can(before, "staff.manage") && !permissions.includes("staff.manage") ? await revokeInvitesOfRole(tx, id) : 0;
    const changes = {
      ...(JSON.stringify(current.name) !== JSON.stringify(row.name) && { name: { from: current.name, to: row.name } }),
      ...(JSON.stringify(before.permissions) !== JSON.stringify(permissions) && {
        permissions: { from: before.permissions, to: permissions },
      }),
      ...(revoked && { invitesRevoked: { to: revoked } }),
    };
    if (Object.keys(changes).length > 0) {
      await recordAudit(tx, actor, {
        action: "role.update",
        entityType: "role",
        entityId: id,
        entityLabel: await roleLabel(tx, row),
        changes,
      });
    }
    // Everyone with this role gains or loses access to settings, staff or roles at once: as for a role change.
    const powers = (r: StaffRole) => POWERFUL.filter((p) => can(r, p)).join(", ");
    const after = toStaffRole(row);
    if (powers(before) !== powers(after)) {
      await alertAdmins(tx, actor, "roleChange", `${await roleLabel(tx, row)}: ${powers(before) || "—"} → ${powers(after) || "—"}`);
    }
    return after;
  });
}

/** Only a role nobody has and no open invite gives. */
export async function deleteRole(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const own = await lockActorRole(tx, actor, "roles.manage");
    const current = await lockRole(tx, id, own);
    const [members] = await tx.select({ n: count() }).from(staff).where(eq(staff.roleId, id));
    const [invites] = await tx
      .select({ n: count() })
      .from(staffInvite)
      .where(and(eq(staffInvite.roleId, id), isNull(staffInvite.acceptedAt), isNull(staffInvite.revokedAt)));
    if ((members?.n ?? 0) > 0 || (invites?.n ?? 0) > 0) throw new DomainError("role_in_use");
    // Old invites (accepted or revoked) still point at it: they go too, they are of no use anymore.
    await tx.delete(staffInvite).where(eq(staffInvite.roleId, id));
    await tx.delete(role).where(eq(role.id, id));
    await recordAudit(tx, actor, {
      action: "role.delete",
      entityType: "role",
      entityId: id,
      entityLabel: await roleLabel(tx, current),
      changes: { name: { from: current.name }, permissions: { from: current.permissions } },
    });
  });
}

/** Revokes the open invites sent by whoever has this role. */
async function revokeInvitesOfRole(tx: Tx, roleId: string): Promise<number> {
  const senders = tx.select({ userId: staff.userId }).from(staff).where(eq(staff.roleId, roleId));
  const revoked = await tx
    .update(staffInvite)
    .set({ revokedAt: new Date() })
    .where(and(inArray(staffInvite.invitedByUserId, senders), isNull(staffInvite.acceptedAt), isNull(staffInvite.revokedAt)))
    .returning({ id: staffInvite.id });
  return revoked.length;
}

/** The names of the starting roles (as migration 0031_roles made them). */
const STARTING_NAMES: Record<StartingRole, LocalizedText> = {
  admin: { nl: "Beheerder", en: "Administrator" },
  board: { nl: "Bestuur", en: "Board" },
  box_office: { nl: "Kassa", en: "Box office" },
  scanner: { nl: "Scanner", en: "Scanner" },
};

/** Makes the starting roles that are missing (setup, tests); one that exists stays as the organization changed it. */
export async function ensureStartingRoles(q: Reader = db()): Promise<void> {
  await q
    .insert(role)
    .values(STARTING_ROLES.map((key) => ({ key, name: STARTING_NAMES[key], permissions: startingPermissions(key) })))
    .onConflictDoNothing({ target: role.key });
}
