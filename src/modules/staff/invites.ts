import { createHash, randomBytes } from "node:crypto";
import { normalizeEmail } from "@/core/text";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { recordAudit } from "@/modules/audit";
import { createStaffAccount, hashStaffPassword } from "./accounts";
import { type Actor, snapshot } from "@/core/audit";
import { canGrant, inviteDays, isPowerful, type StaffRole } from "@/core/security/permissions";
import type { Locale } from "@/core/locale";
import { ADVISORY_LOCKS, advisoryLock, db, one, type Tx } from "@/db";
import { role, staff, staffInvite, user } from "@/db/schema";
import { queueEmail } from "@/modules/mail/send";
import { getRegional } from "@/modules/organization";
import { DomainError } from "@/core/errors";
import { alertAdmins } from "./alerts";
import { findRole, lockActorRole, roleLabel, toStaffRole } from "./roles";

// Invites: the only way to add staff after setup (design doc 02 §2.6). The link holds a random
// token; only its sha256 is stored. An invite works once and for inviteDays(role) days.
// Someone who already has a login (e.g. access removed earlier) signs in to accept.

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
// The database clock, like the check in usable(): no drift between app and database.
const expiry = (r: StaffRole) => sql`now() + make_interval(days => ${inviteDays(r)})`;

/** Open (not accepted, not revoked) and not expired. */
const usable = () => and(isNull(staffInvite.acceptedAt), isNull(staffInvite.revokedAt), gt(staffInvite.expiresAt, sql`now()`));
const open = () => and(isNull(staffInvite.acceptedAt), isNull(staffInvite.revokedAt));

export type PendingInvite = {
  id: string;
  email: string;
  role: StaffRole;
  invitedBy: string | null;
  createdAt: Date;
  expiresAt: Date;
};

/** Invites that are not accepted or revoked yet, newest first (expired ones too, to resend). */
export async function listInvites(): Promise<PendingInvite[]> {
  const inviter = alias(user, "inviter");
  const rows = await db()
    .select({
      id: staffInvite.id,
      email: staffInvite.email,
      role,
      invitedBy: inviter.name,
      createdAt: staffInvite.createdAt,
      expiresAt: staffInvite.expiresAt,
    })
    .from(staffInvite)
    .innerJoin(role, eq(role.id, staffInvite.roleId))
    .leftJoin(inviter, eq(inviter.id, staffInvite.invitedByUserId))
    .where(open())
    .orderBy(desc(staffInvite.createdAt));
  return rows.map((r) => ({ ...r, role: toStaffRole(r.role) }));
}

/**
 * Invites someone and mails the link. An earlier open invite for the same address is
 * revoked, so only the newest link works. Only for a role with nothing more than the inviter may do.
 */
export async function createInvite(input: {
  email: string;
  roleId: string;
  inviter: { id: string; name: string };
  actor: Actor;
}): Promise<{ id: string }> {
  const email = normalizeEmail(input.email);
  const token = newToken();
  const locale = await inviteLocale();

  return db().transaction(async (tx) => {
    const own = await lockActorRole(tx, input.actor, "staff.manage");
    const invited = await findRole(input.roleId, tx);
    if (!invited) throw new DomainError("role_not_found");
    if (own && !canGrant(own, invited)) throw new DomainError("permission_not_yours");
    // Two invites for the same address at once would both stay open: one at a time per address.
    await advisoryLock(tx, ADVISORY_LOCKS.staffInvites, email);
    const [member] = await tx.select({ id: staff.id }).from(staff).innerJoin(user, eq(user.id, staff.userId)).where(eq(user.email, email));
    if (member) throw new DomainError("already_staff");

    await tx
      .update(staffInvite)
      .set({ revokedAt: new Date() })
      .where(and(eq(sql`lower(${staffInvite.email})`, email), open()));
    const row = one(
      await tx
        .insert(staffInvite)
        .values({ email, roleId: invited.id, tokenHash: hashToken(token), invitedByUserId: input.inviter.id, expiresAt: expiry(invited) })
        .returning({ id: staffInvite.id }),
    );
    const label = await roleLabel(tx, invited);
    await recordAudit(tx, input.actor, {
      action: "staff.invite_create",
      entityType: "staff_invite",
      entityId: row.id,
      entityLabel: email,
      changes: snapshot({ email, role: label }),
    });
    // A new person who can hand out access or change the organization: the other admins hear about it.
    if (isPowerful(invited)) await alertAdmins(tx, input.actor, "adminInvited", `${email} (${label})`);
    await mailInvite(tx, { email, role: invited, token, inviterName: input.inviter.name, locale });
    return { id: row.id };
  });
}

/** A new link (the old one stops working) and a fresh expiry, mailed again. */
export async function resendInvite(input: { id: string; inviter: { id: string; name: string }; actor: Actor }): Promise<void> {
  const token = newToken();
  const locale = await inviteLocale();
  await db().transaction(async (tx) => {
    const own = await lockActorRole(tx, input.actor, "staff.manage");
    const [current] = await tx
      .select({ role })
      .from(staffInvite)
      .innerJoin(role, eq(role.id, staffInvite.roleId))
      .where(and(eq(staffInvite.id, input.id), open()))
      .for("update", { of: staffInvite });
    if (!current) throw new DomainError("invite_not_found");
    const invited = toStaffRole(current.role);
    // Sending it again makes it the resender's invite: the same rule as inviting.
    if (own && !canGrant(own, invited)) throw new DomainError("permission_not_yours");
    const updated = one(
      await tx
        .update(staffInvite)
        .set({ tokenHash: hashToken(token), expiresAt: expiry(invited), invitedByUserId: input.inviter.id })
        .where(eq(staffInvite.id, input.id))
        .returning({ email: staffInvite.email }),
    );
    await recordAudit(tx, input.actor, {
      action: "staff.invite_resend",
      entityType: "staff_invite",
      entityId: input.id,
      entityLabel: updated.email,
    });
    await mailInvite(tx, { ...updated, role: invited, token, inviterName: input.inviter.name, locale });
  });
}

export async function revokeInvite(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const own = await lockActorRole(tx, actor, "staff.manage");
    const [current] = await tx
      .select({ role })
      .from(staffInvite)
      .innerJoin(role, eq(role.id, staffInvite.roleId))
      .where(and(eq(staffInvite.id, id), open()))
      .for("update", { of: staffInvite });
    if (!current) throw new DomainError("invite_not_found");
    // Only someone who could have sent it: else a staff manager could block an invite for a role above their own.
    if (own && !canGrant(own, toStaffRole(current.role))) throw new DomainError("permission_not_yours");
    const [row] = await tx
      .update(staffInvite)
      .set({ revokedAt: new Date() })
      .where(and(eq(staffInvite.id, id), open()))
      .returning({ email: staffInvite.email, roleId: staffInvite.roleId });
    if (!row) throw new DomainError("invite_not_found");
    const revoked = await findRole(row.roleId, tx);
    await recordAudit(tx, actor, {
      action: "staff.invite_revoke",
      entityType: "staff_invite",
      entityId: id,
      entityLabel: row.email,
      changes: { role: { from: revoked ? await roleLabel(tx, revoked) : null } },
    });
  });
}

/** What the invite page shows, or null when the link does not work (anymore). */
export async function findInvite(token: string): Promise<{ email: string; role: StaffRole; hasAccount: boolean } | null> {
  const [row] = await db()
    .select({ email: staffInvite.email, role })
    .from(staffInvite)
    .innerJoin(role, eq(role.id, staffInvite.roleId))
    .where(and(eq(staffInvite.tokenHash, hashToken(token)), usable()));
  if (!row) return null;
  const invite = { email: row.email, role: toStaffRole(row.role) };
  const [existing] = await db()
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, normalizeEmail(invite.email)));
  return { ...invite, hasAccount: !!existing };
}

/**
 * Accepts an invite. Without a login yet: `newAccount` creates one. With a login: the
 * caller must be signed in as that address (`signedInUserId`).
 */
export async function acceptInvite(
  token: string,
  input: ({ newAccount: { name: string; password: string } } | { signedInUserId: string }) & { ip: string | null },
): Promise<{ email: string }> {
  // Before the transaction: the claimed invite row stays locked while it runs.
  const newAccount =
    "newAccount" in input ? { name: input.newAccount.name, passwordHash: await hashStaffPassword(input.newAccount.password) } : null;
  const signedInUserId = "signedInUserId" in input ? input.signedInUserId : null;
  return db().transaction(async (tx) => {
    // Claim the invite first: a second request with the same link finds nothing.
    const [invite] = await tx
      .update(staffInvite)
      .set({ acceptedAt: new Date() })
      .where(and(eq(staffInvite.tokenHash, hashToken(token)), usable()))
      .returning({ id: staffInvite.id, email: staffInvite.email, roleId: staffInvite.roleId, invitedBy: staffInvite.invitedByUserId });
    if (!invite) throw new DomainError("invite_invalid");
    const given = await findRole(invite.roleId, tx);
    // The sender must still be allowed to give this role now: a demotion since the invite takes it back.
    const sender = invite.invitedBy
      ? (await tx.select({ role }).from(staff).innerJoin(role, eq(role.id, staff.roleId)).where(eq(staff.userId, invite.invitedBy)))[0]
      : undefined;
    if (!sender || !given || !canGrant(toStaffRole(sender.role), given)) throw new DomainError("invite_invalid");
    const givenLabel = given ? await roleLabel(tx, given) : null;
    const accepted = (userId: string, name: string) =>
      recordAudit(
        tx,
        { type: "user", userId, name, ip: input.ip },
        {
          action: "staff.invite_accept",
          entityType: "user",
          entityId: userId,
          entityLabel: invite.email,
          changes: { role: { to: givenLabel } },
        },
      );

    if (newAccount) {
      const { userId } = await createStaffAccount({ email: invite.email, roleId: invite.roleId, ...newAccount }, tx);
      await accepted(userId, newAccount.name);
      return { email: invite.email };
    }

    if (!signedInUserId) throw new DomainError("wrong_account");
    const [account] = await tx.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, signedInUserId));
    if (!account || normalizeEmail(account.email) !== invite.email) throw new DomainError("wrong_account");
    const [member] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.userId, signedInUserId));
    if (member) throw new DomainError("already_staff");
    await tx.insert(staff).values({ userId: signedInUserId, roleId: invite.roleId });
    await accepted(signedInUserId, account.name);
    return { email: invite.email };
  });
}

/** We do not know the invitee's language yet: the organization's default. */
async function inviteLocale(): Promise<Locale> {
  return (await getRegional()).defaultLocale;
}

/** In the transaction of the invite: no link mailed for an invite that was not saved, and the other way round. */
async function mailInvite(tx: Tx, invite: { email: string; role: StaffRole; token: string; inviterName: string; locale: Locale }) {
  await queueEmail(
    {
      to: invite.email,
      template: "staffInvite",
      locale: invite.locale,
      data: { inviterName: invite.inviterName, role: invite.role.name, token: invite.token, days: inviteDays(invite.role) },
    },
    tx,
  );
}
