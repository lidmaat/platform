import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/dashboard/page-parts";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { subscriptionChoices } from "@/modules/subscriptions";
import { SubscriptionForm } from "../subscription-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("subscriptions"))("add") };
}

export default async function NewSubscriptionPage() {
  await requireStaffPage("events.manage");
  const [t, plans, { enabled, fallback, timeZone }] = await Promise.all([
    getTranslations("subscriptions"),
    subscriptionChoices(),
    getLocaleSettings(),
  ]);
  return (
    <div className="space-y-8">
      <PageHeader title={t("add")} description={t("addDescription")} />
      {plans.length === 0 ? (
        <p className="text-muted-foreground">{t("form.noPlans")}</p>
      ) : (
        <SubscriptionForm plans={plans} locales={enabled} defaultLocale={fallback} timeZone={timeZone} />
      )}
    </div>
  );
}
