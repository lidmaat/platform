import { eq } from "drizzle-orm";
import { type Actor } from "@/core/audit";
import { receivesSecurityAlerts, recommendsTwoFactor, rolePermissions } from "@/core/security/permissions";
import { db, type Tx } from "@/db";
import { role, staff, user } from "@/db/schema";
import { logger } from "@/server/logger";
import { queueEmail } from "@/modules/mail/send";
import { type ADMIN_ALERTS } from "@/modules/mail/templates";
import { getRegional } from "@/modules/organization";

// Two-factor sign-in is advised, not forced (design doc 02 §2.6, 2026-12-02). So that one leaked password does not go
// unnoticed, every other person who can hand out access or change the organization hears about the changes an
// intruder would make first: a payment provider's keys, someone's role, a new person with such a role, 2FA turned off.

export type AdminAlert = (typeof ADMIN_ALERTS)[number];

// Not roles.ts: that module alerts too, and the two would import each other.
const powersOf = (r: { key: string | null; permissions: string[] }) => ({ permissions: rolePermissions(r.key, r.permissions) });

/**
 * Mails everyone whose role recommends 2FA (settings, staff or roles), except the actor, that `actor` made this change
 * to `subject` (a provider's name, a person). Pass the transaction of the change (the mails go only when it commits), or
 * null after a change made elsewhere (Better Auth).
 * Returns how many were queued.
 */
export async function alertAdmins(tx: Tx | null, actor: Actor, change: AdminAlert, subject: string): Promise<number> {
  const members = await (tx ?? db())
    .select({ userId: user.id, email: user.email, name: user.name, locale: user.locale, role })
    .from(staff)
    .innerJoin(user, eq(user.id, staff.userId))
    .innerJoin(role, eq(role.id, staff.roleId));
  const told = members.filter((m) => m.userId !== actor.userId && receivesSecurityAlerts(powersOf(m.role)));
  if (told.length === 0) return 0;
  const fallback = (await getRegional(tx ?? undefined)).defaultLocale;
  const actorName = actor.name ?? actor.type;
  for (const m of told) {
    await queueEmail(
      {
        to: m.email,
        userId: m.userId,
        template: "adminAlert",
        locale: m.locale ?? fallback,
        data: { name: m.name, actor: actorName, change, subject: subject.slice(0, 300) },
      },
      tx ?? undefined,
    );
  }
  logger.info({ change, told: told.length }, "admins told about a sensitive change");
  return told.length;
}

/** After someone turned off 2FA (Better Auth's hook, src/modules/auth/index.ts): the others hear it when 2FA was advised for their role. */
export async function alertAdminsTwoFactorOff(actor: Actor): Promise<void> {
  if (!actor.userId) return;
  try {
    const [own] = await db().select({ role }).from(staff).innerJoin(role, eq(role.id, staff.roleId)).where(eq(staff.userId, actor.userId));
    if (own && recommendsTwoFactor(powersOf(own.role))) await alertAdmins(null, actor, "twoFactorDisabled", actor.name ?? "");
  } catch (err) {
    logger.error({ err }, "admins not told about 2FA turned off");
  }
}
