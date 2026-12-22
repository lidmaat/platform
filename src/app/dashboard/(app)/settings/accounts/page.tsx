import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { canGrant, inviteDays, isAdminRole, type StaffRole } from "@/core/security/permissions";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { listInvites } from "@/modules/staff";
import { listStaff } from "@/modules/staff";
import { listRoles } from "@/modules/staff";
import { InviteButton, InviteList, MemberList, type RoleOption } from "./staff";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("accounts");
  return { title: t("metaTitle") };
}

export default async function AccountsPage() {
  const { user, role: own } = await requireStaffPage("staff.manage");
  const now = new Date();
  const [t, members, invites, roles, locale] = await Promise.all([
    getTranslations("accounts"),
    listStaff(),
    listInvites(),
    listRoles(),
    getLocale(),
  ]);
  const name = (r: Pick<StaffRole, "name">) => resolveText(r.name, locale, locale);
  // Only roles with nothing more than you may do yourself can be given (design doc 05 §6).
  const options: RoleOption[] = roles.map((r) => ({
    id: r.id,
    key: r.key,
    name: name(r),
    assignable: canGrant(own, r),
    inviteDays: inviteDays(r),
  }));

  return (
    <div className="space-y-10">
      <PageHeader sub title={t("title")} description={t("description")}>
        <InviteButton roles={options.filter((o) => o.assignable)} />
      </PageHeader>

      <MemberList
        currentUserId={user.id}
        roles={options}
        members={members.map((m) => ({
          id: m.id,
          userId: m.userId,
          name: m.name,
          email: m.email,
          isOwner: m.isOwner,
          twoFactorEnabled: m.twoFactorEnabled,
          roleId: m.role.id,
          roleName: name(m.role),
          isAdmin: isAdminRole(m.role),
          mayChange: canGrant(own, m.role),
        }))}
      />

      {invites.length > 0 && (
        <InviteList
          invites={invites.map((i) => ({
            id: i.id,
            email: i.email,
            invitedBy: i.invitedBy,
            roleName: name(i.role),
            expiresAt: i.expiresAt.toISOString(),
            expired: i.expiresAt < now,
          }))}
        />
      )}
    </div>
  );
}
