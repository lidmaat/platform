import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { PriceTable } from "@/components/public/price-table";
import { Badge } from "@/components/ui/badge";
import { ROUTES } from "@/core/constants";
import { priceInZone } from "@/core/events";
import type { Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import type { SubscriptionPage } from "@/modules/subscriptions";
import { listSeats } from "@/seating/layout";

/** The dates of a subscription, soonest first; a cancelled one stays in the list, marked. */
export function SubscriptionDates({ dates, fallback, timeZone }: { dates: SubscriptionPage["dates"]; fallback: Locale; timeZone: string }) {
  const t = useTranslations("public");
  const format = useFormatter();
  const locale = useLocale();
  return (
    <section aria-labelledby="dates" className="space-y-3">
      <h2 id="dates" className="text-xl font-semibold">
        {t("subscription.dates", { count: dates.filter((d) => d.status === "scheduled").length })}
      </h2>
      <ul className="divide-y rounded-xl lg:mr-86 border bg-card text-sm">
        {dates.map((d) => {
          const title = resolveText(d.eventTitle, locale, fallback);
          return (
            <li key={d.performanceId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <span className="min-w-56">{format.dateTime(d.startsAt, { dateStyle: "full", timeStyle: "short", timeZone })}</span>
              {d.live ? (
                <Link href={ROUTES.publicEvent(d.eventSlug)} className="font-medium underline">
                  {title}
                </Link>
              ) : (
                <span className="font-medium">{title}</span>
              )}
              {d.venueName && <span className="text-muted-foreground">{d.venueName}</span>}
              {d.status === "cancelled" && <Badge variant="outline">{t("status.cancelled")}</Badge>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What each rate costs for one seat on all dates. */
export function SubscriptionPrices({ rates, layout, fallback }: Pick<SubscriptionPage, "rates" | "layout"> & { fallback: Locale }) {
  const t = useTranslations("public");
  const format = useFormatter();
  const locale = useLocale();
  if (rates.length === 0) return null;
  const used = new Set(layout ? listSeats(layout).map((s) => s.zone) : []);
  const priceText = (price: ReturnType<typeof priceInZone>) =>
    price === "unavailable" ? t("notForSale") : format.number((price ?? 0) / 100, { style: "currency", currency: "EUR" });
  return (
    <section aria-labelledby="prices" className="space-y-3">
      <h2 id="prices" className="text-xl font-semibold">
        {t("prices")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("subscription.pricesHint")}</p>
      <PriceTable
        types={rates.map((r) => ({
          id: r.id,
          name: resolveText(r.name, locale, fallback),
          description: resolveText(r.description, locale, fallback),
          price: priceText(r.priceCents),
        }))}
        zones={(layout?.zones ?? [])
          .filter((z) => used.has(z.key))
          .map((z) => ({
            key: z.key,
            name: resolveText(z.name, locale, fallback),
            color: z.color,
            prices: rates.map((r) => priceText(priceInZone(r, z.key))),
          }))}
      />
    </section>
  );
}
