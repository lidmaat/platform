import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BoxOfficeSale } from "@/app/dashboard/(app)/tickets/events/[slug]/[date]/sell/sale";
import { PageHeader } from "@/components/dashboard/page-parts";
import { ROUTES } from "@/core/constants";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { subscriptionStarted } from "@/core/subscriptions";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { findSubscriptionPage, getSubscription, subscriptionUnavailable } from "@/modules/subscriptions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("subscriptions"))("sell") };
}

export default async function SubscriptionSellPage({ params }: PageProps<"/dashboard/tickets/subscriptions/[slug]/sell">) {
  await requireStaffPage("orders.create");
  const { slug } = await params;
  const [subscription, page] = await Promise.all([getSubscription({ slug }), findSubscriptionPage(slug)]);
  if (!subscription || !page) notFound();
  const [t, localeName, { enabled, fallback }, states] = await Promise.all([
    getTranslations("subscriptions"),
    getLocale(),
    getLocaleSettings(),
    subscriptionUnavailable(subscription.dates),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const name = resolveText(subscription.name, locale, fallback);
  return (
    <div className="space-y-6">
      <Link href={ROUTES.subscription(slug)} className="text-sm underline underline-offset-4">
        {t("backToSubscription")}
      </Link>
      <PageHeader
        title={t("sellTitle", { name })}
        description={t("sellDescription", { count: subscription.dates.filter((d) => d.status === "scheduled").length })}
      />
      {page.layout && !subscriptionStarted(subscription.dates, new Date()) ? (
        <BoxOfficeSale
          subscriptionId={subscription.id}
          seats={{ layout: page.layout, planName: name, states }}
          placesLeft={null}
          types={subscription.rates.map((r) => ({
            id: r.id,
            label: resolveText(r.name, locale, fallback),
            boxOfficeOnly: r.visibility === "box_office_only",
            requiresAttendeeName: r.requiresAttendeeName,
            persons: 1,
            priceCents: r.priceCents,
            zonePrices: r.zonePrices,
          }))}
          locales={enabled}
          locale={locale}
          fallback={fallback}
        />
      ) : (
        <p>{t("cannotSell")}</p>
      )}
    </div>
  );
}
