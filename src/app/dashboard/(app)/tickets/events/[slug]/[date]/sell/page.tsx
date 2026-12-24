import { type Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { earlyText, entryText, passText, slotDays } from "@/core/events";
import Link from "next/link";
import { ROUTES } from "@/core/constants";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { extrasForSale, getPerformanceSeats } from "@/modules/events";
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
  const { event, performance: found } = await loadDate(slug, date);
  const performance = await findBoxOfficePerformance(found.id);
  if (!performance) notFound();
  const [types, seats, extras, t, tEntry, tEarly, format, localeName, { enabled, fallback, timeZone }] = await Promise.all([
    boxOfficeTicketTypes(performance.eventId, performance.id),
    performance.hasSeats ? getPerformanceSeats(performance.id) : null,
    extrasForSale(performance.eventId),
    getTranslations("boxOffice"),
    getTranslations("public.entry"),
    getTranslations("public.early"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const now = new Date();
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const label = (ty: (typeof types)[number]) =>
    [
      resolveText(ty.name, locale, fallback),
      ty.persons > 1 && t("persons", { count: ty.persons }),
      ty.visits ? t("visits", { count: ty.visits }) : ty.passDates && passText(ty.passDates, format, tEntry, timeZone),
      !ty.passDates && entryText(ty, tEntry),
      ty.early && earlyText(ty.early, null, format, tEarly, timeZone),
    ]
      .filter(Boolean)
      .join(" · ");
  const slots = found.timeSlot ? slotDays(event.performances, timeZone).find((day) => day.includes(found))! : [];
  // Not over yet, with free places: what a flex pass can be for.
  const flexDates = event.performances.filter(
    (p) => p.status === "scheduled" && p.seatingPlanId === null && (p.endsAt ?? p.startsAt).getTime() > now.getTime() - 6 * 3600_000,
  );
  return (
    <div className="space-y-6">
      {slots.length > 1 && (
        <nav aria-label={t("otherSlots")} className="flex flex-wrap gap-2">
          {slots
            .filter((s) => s.status === "scheduled")
            .map((s) => (
              <Link
                key={s.id}
                href={ROUTES.eventDateSell(event.slug, s.slug)}
                aria-current={s.id === found.id ? "page" : undefined}
                className={cn(buttonVariants({ variant: s.id === found.id ? "default" : "outline", size: "sm" }), "tabular-nums")}
              >
                {format.dateTime(s.startsAt, { timeStyle: "short", timeZone })}
              </Link>
            ))}
        </nav>
      )}
      <BoxOfficeSale
        key={performance.id}
        flexTypes={types.flatMap((ty) =>
          ty.flexDates === null
            ? []
            : [
                {
                  ...ty,
                  flexDates: ty.flexDates,
                  label: label(ty),
                  dates: flexDates
                    .filter((p) => !ty.performanceIds || ty.performanceIds.includes(p.id))
                    .map((p) => ({
                      id: p.id,
                      label: format.dateTime(p.startsAt, {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone,
                      }),
                    })),
                },
              ],
        )}
        performanceId={performance.id}
        seats={
          seats && seats.frozen
            ? { layout: seats.layout, planName: seats.planName, states: Object.fromEntries(seats.seats.map((s) => [s.key, s.status])) }
            : null
        }
        placesLeft={performance.placesLeft}
        types={types.filter((ty) => ty.flexDates === null).map((ty) => ({ ...ty, label: label(ty) }))}
        extras={extras}
        locales={enabled}
        locale={locale}
        fallback={fallback}
      />
    </div>
  );
}
