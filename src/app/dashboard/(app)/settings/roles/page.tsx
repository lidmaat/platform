import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { listRoles } from "@/modules/staff";
import { AddRole, RoleList } from "./roles";

// The organization's roles (design doc 05 §6): who may do what. Making and changing them needs roles.manage; nobody gives
// more than they have, nor changes their own role, and the admin role stays as it is.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("rolesPage");
  return { title: t("metaTitle") };
}

export default async function RolesPage() {
  const { role: own } = await requireStaffPage("roles.manage");
  const [t, roles, { enabled, fallback }, locale] = await Promise.all([
    getTranslations("rolesPage"),
    listRoles(),
    getLocaleSettings(),
    getLocale(),
  ]);
  const languages = { locales: enabled, defaultLocale: fallback };
  const mine = [...own.permissions];

  return (
    <div className="space-y-8">
      <PageHeader sub title={t("title")} description={t("description")}>
        <AddRole mine={mine} {...languages} />
      </PageHeader>
      <RoleList
        roles={roles.map((r) => ({ ...r, permissions: [...r.permissions], own: r.id === own.id }))}
        mine={mine}
        locale={locale}
        {...languages}
      />
    </div>
  );
}
