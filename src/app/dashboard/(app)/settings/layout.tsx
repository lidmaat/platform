import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { settingsTabsFor } from "@/components/dashboard/settings-tabs";
import { TabNav } from "@/components/dashboard/tab-nav";
import { ROUTES } from "@/core/constants";
import { requireStaffPage } from "@/modules/auth/session";

// Settings: the organization, payments, accounts, seasons and the audit trail, as tabs. Each tab checks its own
// permission; who may open none of them gets a 404, as for a page that does not exist.

export default async function SettingsLayout({ children }: LayoutProps<"/dashboard/settings">) {
  const { role } = await requireStaffPage();
  const tabs = settingsTabsFor(role);
  if (tabs.length === 0) notFound();
  const t = await getTranslations("settingsTabs");
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <TabNav label={t("label")} tabs={tabs.map((tab) => ({ href: tab.href, label: t(tab.label), exact: tab.href === ROUTES.settings }))} />
      {children}
    </div>
  );
}
