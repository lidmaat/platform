import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/dashboard/page-parts";
import { ROUTES } from "@/core/constants";
import { nearestPerformance, slotDays } from "@/core/events";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { listScannablePerformances } from "@/modules/orders";
import { peekEvent } from "../events/[slug]/load";

// The box office (design doc 05 §7): straight to the sale of the date that is on now or next, like the scan page picks one.
// With more dates on the same evening, the staff member picks; without any, there is nothing to sell.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("kassa"))("title") };
}

export default async function KassaPage() {
  await requireStaffPage("orders.create");
  const now = new Date();
  const [performances, { fallback, timeZone }] = await Promise.all([listScannablePerformances(now), getLocaleSettings()]);
  // The nearest date, and anything else starting within six hours of it: those are the ones to choose between.
  const first = nearestPerformance(performances, now);
  const near = first ? performances.filter((p) => Math.abs(p.startsAt.getTime() - first.startsAt.getTime()) < SAME_EVENING_MS) : [];
  // Of a day with time slots: the one that is on, or the next. The sale has links to the others.
  const slugs = new Map<string, string>();
  for (const p of near) {
    const day =
      p.slots && slotDays((await peekEvent(p.eventSlug))?.performances ?? [], timeZone).find((slots) => slots.some((s) => s.id === p.id));
    slugs.set(p.id, (day && (day.find((s) => s.endsAt! > now) ?? day.at(-1)!).slug) || p.slug);
  }
  if (near.length === 1 && first) redirect(ROUTES.eventDateSell(first.eventSlug, slugs.get(first.id)!));

  const [t, format, localeName] = await Promise.all([getTranslations("kassa"), getFormatter(), getLocale()]);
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
              <Link href={ROUTES.eventDateSell(p.eventSlug, slugs.get(p.id)!)} className="block p-4 hover:bg-muted/50">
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
