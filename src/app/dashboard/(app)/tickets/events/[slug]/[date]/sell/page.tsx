import { type Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { entryText, passText } from "@/core/events";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { getPerformanceSeats } from "@/modules/events";
import { boxOfficeTicketTypes, findBoxOfficePerformance } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { loadDate } from "../../load";
import { BoxOfficeSale } from "./sale";

// Adding an order to a date (design doc 05 §7, the box office): seats or places, a ticket type each, the buyer, the payment.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("date.addOrder") };
}

export default async function DateSellPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/[date]/sell">) {
  await requireStaffPage("orders.create");
  const { slug, date } = await params;
  const { performance: found } = await loadDate(slug, date);
  const performance = await findBoxOfficePerformance(found.id);
  if (!performance) notFound();
  const [types, seats, tEntry, format, localeName, { enabled, fallback, timeZone }] = await Promise.all([
    boxOfficeTicketTypes(performance.eventId, performance.id),
    performance.hasSeats ? getPerformanceSeats(performance.id) : null,
    getTranslations("public.entry"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  return (
    <BoxOfficeSale
      performanceId={performance.id}
      seats={
        seats && seats.frozen
          ? { layout: seats.layout, planName: seats.planName, states: Object.fromEntries(seats.seats.map((s) => [s.key, s.status])) }
          : null
      }
      placesLeft={performance.placesLeft}
      types={types.map((ty) => ({
        ...ty,
        label: [
          resolveText(ty.name, locale, fallback),
          ty.passDates ? passText(ty.passDates, format, tEntry, timeZone) : entryText(ty, tEntry),
        ]
          .filter(Boolean)
          .join(" · "),
      }))}
      locales={enabled}
      locale={locale}
      fallback={fallback}
    />
  );
}
