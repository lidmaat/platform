import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/dashboard/page-parts";
import { ROUTES } from "@/core/constants";
import { nearestPerformance } from "@/core/events";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { listScannablePerformances } from "@/modules/orders";

// The box office (design doc 05 §7): straight to the sale of the date that is on now or next, like the scan page picks one.
// With more dates on the same evening, the staff member picks; without any, there is nothing to sell.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("kassa"))("title") };
}

export default async function KassaPage() {
  await requireStaffPage("orders.create");
  const performances = await listScannablePerformances();
  // The nearest date, and anything else starting within six hours of it: those are the ones to choose between.
  const first = nearestPerformance(performances, new Date());
  const near = first ? performances.filter((p) => Math.abs(p.startsAt.getTime() - first.startsAt.getTime()) < SAME_EVENING_MS) : [];
  if (near.length === 1 && first) redirect(ROUTES.eventDateSell(first.eventSlug, first.slug));

  const [t, format, localeName, { fallback, timeZone }] = await Promise.all([
    getTranslations("kassa"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  return (
    <div className="space-y-6">
      <PageHeader title={t("title")} description={near.length === 0 ? t("none") : t("choose")} />
      {near.length === 0 ? (
        <Link href={ROUTES.events} className="text-sm underline underline-offset-4">
          {t("toEvents")}
        </Link>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {near.map((p) => (
            <li key={p.id}>
              <Link href={ROUTES.eventDateSell(p.eventSlug, p.slug)} className="block p-4 hover:bg-muted/50">
                <span className="font-medium">{resolveText(p.eventTitle, locale, fallback)}</span>
                <span className="block text-sm text-muted-foreground">
                  {format.dateTime(p.startsAt, {
                    weekday: "short",
                    day: "numeric",
                    month: "long",
                    hour: "2-digit",
                    minute: "2-digit",
                    timeZone,
                  })}
                  {p.venueName ? ` · ${p.venueName}` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const SAME_EVENING_MS = 6 * 60 * 60 * 1000;
