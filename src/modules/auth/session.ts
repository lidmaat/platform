import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { ROUTES } from "@/core/constants";
import { can, type Permission } from "@/core/security/permissions";
import { loadStaffSession, type LoadedSession, type StaffSession } from "./index";

export type { LoadedSession, StaffSession };

/** The signed-in user and their staff role (role null = signed in, but no staff access). */
export const getSession = cache(async () => loadStaffSession(await headers()));

/**
 * Use at the top of a dashboard page anyone signed in may see (the overview, your own account).
 * Without a session → login. The proxy already sends visitors without a session cookie there; this
 * catches a cookie that is forged or expired.
 */
export async function requireUserPage(): Promise<LoadedSession> {
  const session = await getSession();
  if (!session) redirect(ROUTES.login);
  return session;
}

/**
 * Use at the top of every staff page of the dashboard. Without a session → login; without a role or
 * the given permission → notFound(): the same page as a path that does not exist ([...missing]), so
 * nobody can find out which pages there are (design doc 14 §4, V5). 2FA is advised, not required (banner in
 * the dashboard layout).
 * The API has its own, `requireStaff` in src/api/middleware.ts, and answers 403 there.
 */
export async function requireStaffPage(permission?: Permission): Promise<StaffSession> {
  const session = await requireUserPage();
  if (!session.role) notFound();
  if (permission && !can(session.role, permission)) notFound();
  return { ...session, role: session.role };
}

/**
 * For generateMetadata of staff pages: whether the visitor may see the page. Metadata is
 * resolved next to the page, not after its requireStaffPage(), and ends up in the response even
 * when the page redirects: check this before reading anything for the title.
 */
export async function staffCan(permission: Permission): Promise<boolean> {
  const session = await getSession();
  return !!session?.role && can(session.role, permission);
}
