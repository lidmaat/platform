import { hashPassword } from "better-auth/crypto";
import { normalizeEmail } from "@/core/text";
import { DomainError } from "@/core/errors";
import { db, type Tx } from "@/db";
import { account, staff, user } from "@/db/schema";

// Creating a staff login (design doc 05 §6): /setup and accepted invites. Apart from ./index.ts, so
// ./invites.ts can use it without importing the module's own barrel.

/** Hashing takes a while (scrypt): do it before opening a transaction, and pass the result as `passwordHash`. */
export const hashStaffPassword = hashPassword;

/**
 * Creates a login with a password and gives it a staff role, in one transaction.
 * Sign-up is disabled in Better Auth, so this is the only way accounts are made
 * (/setup, later also invites). Pass `tx` to make it part of a larger transaction; then pass
 * `passwordHash` (from hashStaffPassword) so no lock is held while hashing.
 */
export async function createStaffAccount(
  input: { email: string; name: string; roleId: string; owner?: boolean } & ({ password: string } | { passwordHash: string }),
  tx?: Tx,
): Promise<{ userId: string }> {
  const email = normalizeEmail(input.email);
  const passwordHash = "passwordHash" in input ? input.passwordHash : await hashPassword(input.password);

  return (tx ?? db()).transaction(async (tx) => {
    // One statement: two requests for the same address cannot both pass a check first.
    const [created] = await tx
      .insert(user)
      .values({ email, name: input.name.trim(), emailVerified: true })
      .onConflictDoNothing({ target: user.email })
      .returning({ id: user.id });
    if (!created) throw new DomainError("email_taken");
    // Same shape Better Auth uses for email + password logins.
    await tx.insert(account).values({
      userId: created.id,
      accountId: created.id,
      providerId: "credential",
      password: passwordHash,
    });
    await tx.insert(staff).values({ userId: created.id, roleId: input.roleId, isOwner: input.owner ?? false });
    return { userId: created.id };
  });
}
