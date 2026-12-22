import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { settingsTabsFor } from "@/components/dashboard/settings-tabs";
import { can } from "@/core/security/permissions";
import { requireStaffPage } from "@/modules/auth/session";
import { timeZoneOptions } from "@/core/organization";
import { getOrganizationSettings } from "@/modules/organization";
import { BrandingForm } from "./branding-form";
import { GeneralForm } from "./general-form";
import { LocaleForm } from "./locale-form";
import { TestMail } from "./test-mail";

// The organization's own settings: its details, languages and time zone, its look, and a test mail.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("settings");
  return { title: t("metaTitle") };
}

export default async function SettingsPage() {
  const { user, role } = await requireStaffPage();
  // Settings opens here; whoever may not see this tab goes to the first one they may.
  if (!can(role, "settings.manage")) {
    const first = settingsTabsFor(role)[0];
    if (!first) notFound();
    redirect(first.href);
  }
  const [t, settings] = await Promise.all([getTranslations("settings"), getOrganizationSettings()]);

  return (
    <div className="max-w-2xl space-y-12">
      <PageHeader sub title={t("title")} description={t("description")} />
      <GeneralForm settings={settings} />
      <LocaleForm settings={settings} zones={timeZoneOptions(settings.timezone)} />
      <BrandingForm settings={settings} />
      <TestMail email={user.email} />
    </div>
  );
}
