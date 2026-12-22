import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { listSeasons } from "@/modules/seasons";
import { AddSeason, SeasonList } from "./seasons";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("seasons");
  return { title: t("metaTitle") };
}

export default async function SeasonsPage() {
  await requireStaffPage("events.manage");
  const [t, seasons, { enabled, fallback, timeZone }, locale] = await Promise.all([
    getTranslations("seasons"),
    listSeasons(),
    getLocaleSettings(),
    getLocale(),
  ]);
  // en-CA formats as YYYY-MM-DD.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

  return (
    <div className="space-y-8">
      <PageHeader sub title={t("title")} description={t("description")}>
        <AddSeason locales={enabled} defaultLocale={fallback} />
      </PageHeader>
      <SeasonList seasons={seasons} today={today} locale={locale} locales={enabled} defaultLocale={fallback} />
    </div>
  );
}
