import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { RenewalForm } from "@/components/public/renewal-form";
import { SubscriptionDates, SubscriptionPrices } from "@/components/public/subscription-info";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { startingPrice } from "@/core/subscriptions";
import { resolveText } from "@/core/text";
import { getLocaleSettings } from "@/modules/organization/request";
import { findRenewal, findSubscriptionPage } from "@/modules/subscriptions";
import { listSeats } from "@/seating/layout";

// The personal page of who had a seat last season. Its address is a secret: no search engine, no referrer.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.renewal");
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

export default async function RenewalPage({ params }: PageProps<"/s/[slug]/renew/[token]">) {
  const { slug, token } = await params;
  await connection();
  const [found, page] = await Promise.all([findRenewal(slug, token), findSubscriptionPage(slug)]);
  if (!found || !page) notFound();
  const [t, tMap, format, locale, { fallback, timeZone }] = await Promise.all([
    getTranslations("public.renewal"),
    getTranslations("seatMap"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const name = resolveText(page.name, locale, fallback);
  const { renewUntil } = found.subscription;
  const kept = new Set(found.renewal.seatKeys);
  const seats = (page.layout ? listSeats(page.layout) : []).filter((s) => kept.has(s.key));

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold text-brand-dark">{t("title", { name })}</h1>
        {found.status === "open" && renewUntil && (
          <p className="max-w-prose">
            {t("intro", { until: format.dateTime(renewUntil, { dateStyle: "full", timeStyle: "short", timeZone }) })}
          </p>
        )}
      </header>
      {found.status === "open" && seats.length > 0 ? (
        <RenewalForm
          slug={slug}
          token={token}
          seats={seats.map((s) => {
            const cents = startingPrice(page.rates, s.zone);
            return {
              key: s.key,
              name: s.groupKind === "table" ? tMap("tableSeat", { seat: s.label }) : tMap("rowSeat", { row: s.groupLabel, seat: s.label }),
              price: cents === null ? "" : format.number(cents / 100, { style: "currency", currency: "EUR" }),
            };
          })}
        />
      ) : (
        <div className="space-y-3">
          <p>{t(`status.${found.status === "open" ? "over" : found.status}`)}</p>
          <Link href={ROUTES.publicSubscription(slug)} className={buttonVariants({ variant: "outline" })}>
            {t("toSubscription")}
          </Link>
        </div>
      )}
      <SubscriptionDates dates={page.dates} fallback={fallback} timeZone={timeZone} />
      <SubscriptionPrices rates={page.rates} layout={page.layout} fallback={fallback} />
    </div>
  );
}
