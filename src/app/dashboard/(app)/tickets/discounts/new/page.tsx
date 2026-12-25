import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/dashboard/page-parts";
import { requireStaffPage } from "@/modules/auth/session";
import { discountChoices } from "@/modules/discounts";
import { getLocaleSettings } from "@/modules/organization/request";
import { DiscountForm } from "../discount-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("discounts"))("add") };
}

export default async function NewDiscountPage() {
  await requireStaffPage("events.manage");
  const [t, choices, { enabled, fallback, timeZone }] = await Promise.all([
    getTranslations("discounts"),
    discountChoices(),
    getLocaleSettings(),
  ]);
  return (
    <div className="space-y-8">
      <PageHeader title={t("add")} description={t("addDescription")} />
      <DiscountForm choices={choices} locales={enabled} defaultLocale={fallback} timeZone={timeZone} />
    </div>
  );
}
