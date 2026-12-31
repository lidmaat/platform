import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { SubscriptionPicker } from "@/components/public/subscription-picker";
import { SubscriptionDates, SubscriptionPrices } from "@/components/public/subscription-info";
import { ROUTES } from "@/core/constants";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { startingPrice } from "@/core/subscriptions";
import { resolveText } from "@/core/text";
import { getLocaleSettings } from "@/modules/organization/request";
import { findSubscriptionPage, subscriptionUnavailable, type SubscriptionPage } from "@/modules/subscriptions";
import { sharePreview } from "../../share";

// A subscription as a buyer sees it: its dates, the plan with the seats that are free on all of them, and the prices.

async function load(slug: string): Promise<SubscriptionPage> {
  await connection();
  const page = await findSubscriptionPage(slug);
  if (!page) notFound();
  return page;
}

export async function generateMetadata({ params }: PageProps<"/s/[slug]">): Promise<Metadata> {
  const [page, t, locale, { fallback }] = await Promise.all([
    load((await params).slug),
    getTranslations("public"),
    getLocale(),
    getLocaleSettings(),
  ]);
  const title = resolveText(page.name, locale, fallback);
  const description = [t("subscription.dates", { count: page.dates.length }), resolveText(page.description, locale, fallback)]
    .filter(Boolean)
    .join(" · ");
  return { title, ...(await sharePreview({ title, description, path: ROUTES.publicSubscription(page.slug), image: null })) };
}

export default async function SubscriptionBuyPage({ params }: PageProps<"/s/[slug]">) {
  const page = await load((await params).slug);
  const [t, format, locale, { fallback, timeZone }, unavailable] = await Promise.all([
    getTranslations("public"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    page.layout ? subscriptionUnavailable(page.dates) : {},
  ]);
  const name = resolveText(page.name, locale, fallback);
  const description = resolveText(page.description, locale, fallback);
  const seatPrices = Object.fromEntries(
    [null, ...(page.layout?.zones ?? []).map((z) => z.key)].map((zone) => {
      const cents = startingPrice(page.rates, zone);
      return [zone ?? "", cents === null ? t("notForSale") : format.number(cents / 100, { style: "currency", currency: "EUR" })];
    }),
  );
  const sale =
    page.sale === "not_started" && page.salesStartAt
      ? t("subscription.startsAt", { when: format.dateTime(page.salesStartAt, { dateStyle: "full", timeStyle: "short", timeZone }) })
      : page.sale === "open"
        ? page.rates.length === 0 && t("subscription.closed")
        : t(page.sale === "ended" ? "subscription.ended" : "subscription.closed");

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold text-brand-dark">{name}</h1>
        {description && <p className="max-w-prose whitespace-pre-line">{description}</p>}
        {sale && <p className="font-medium">{sale}</p>}
      </header>
      <SubscriptionDates dates={page.dates} fallback={fallback} timeZone={timeZone} />
      {page.layout && page.sale !== "ended" && (
        <section aria-labelledby="seats" className="space-y-3">
          <h2 id="seats" className="text-xl font-semibold">
            {t("subscription.choose")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("subscription.chooseHint")}</p>
          <SubscriptionPicker
            slug={page.slug}
            layout={page.layout}
            unavailable={unavailable}
            locale={isLocale(locale) ? locale : DEFAULT_LOCALE}
            fallback={fallback}
            title={t("seatingPlanOf", { title: name })}
            timeZone={timeZone}
            canOrder={page.sale === "open" && page.rates.length > 0}
            seatPrices={seatPrices}
          />
        </section>
      )}
      <SubscriptionPrices rates={page.rates} layout={page.layout} fallback={fallback} />
    </div>
  );
}
