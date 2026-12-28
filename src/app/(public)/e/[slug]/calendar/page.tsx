import { BackLink } from "@/components/common/back-link";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { SaleBadge } from "@/components/public/availability";
import { buttonVariants } from "@/components/ui/button";
import { monthsOf, monthWeeks } from "@/core/calendar";
import { ROUTES } from "@/core/constants";
import { slotDays } from "@/core/events";
import { resolveText } from "@/core/text";
import { cn } from "@/lib/utils";
import { zonedParts } from "@/core/time";
import { findPublicEvent, type PublicEvent, type PublicPerformance } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";

async function load(slug: string): Promise<PublicEvent> {
  await connection();
  const found = await findPublicEvent(slug);
  if (!found) notFound();
  if ("redirect" in found) permanentRedirect(ROUTES.publicCalendar(found.redirect));
  return found;
}

export async function generateMetadata({ params, searchParams }: PageProps<"/e/[slug]/calendar">): Promise<Metadata> {
  const [event, locale, { fallback }, t] = await Promise.all([
    params.then((p) => load(p.slug)),
    getLocale(),
    getLocaleSettings(),
    getTranslations("public"),
  ]);
  return { title: `${t((await searchParams).day ? "chooseTime" : "chooseDate")} · ${resolveText(event.title, locale, fallback)}` };
}

// "Choose a date" (design doc 05 §3): the performances of the event on a calendar, a month at a time.
// With one date left to order there is nothing to choose: straight to that performance.
// A day with time slots is chosen first, then the hour (`?day=`).
export default async function CalendarPage({ params, searchParams }: PageProps<"/e/[slug]/calendar">) {
  const event = await load((await params).slug);
  const orderable = event.performances.filter((p) => p.sale === "open");
  if (orderable.length === 1) redirect(ROUTES.publicPerformance(event.slug, orderable[0]!.slug));

  const [t, locale, format, { fallback, timeZone }] = await Promise.all([
    getTranslations("public"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
  ]);
  const byDay = new Map<string, PublicPerformance[]>();
  for (const p of event.performances) {
    const day = zonedParts(p.startsAt, timeZone).day;
    byDay.set(day, [...(byDay.get(day) ?? []), p]);
  }
  const { day: asked } = await searchParams;
  const slotsOf = (day: string) => (byDay.get(day) ?? []).filter((p) => p.timeSlot);
  const days = [...new Set(orderable.map((p) => zonedParts(p.startsAt, timeZone).day))];
  const wanted = typeof asked === "string" ? asked : days.length === 1 ? days[0]! : "";
  if (slotsOf(wanted).length > 0) {
    const others = days.some((d) => d !== wanted);
    const day = byDay.get(wanted)!;
    return (
      <div className="max-w-3xl space-y-8">
        <header className="space-y-2">
          <BackLink href={others ? ROUTES.publicCalendar(event.slug) : ROUTES.publicEvent(event.slug)}>
            {t(others ? "otherDay" : "backToEvent")}
          </BackLink>
          <h1 className="text-3xl font-bold text-brand-dark">{t("chooseTime")}</h1>
          <p className="text-muted-foreground">
            {resolveText(event.title, locale, fallback)} · {format.dateTime(day[0]!.startsAt, { dateStyle: "full", timeZone })}
          </p>
        </header>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {day
            .filter((p) => p.sale !== "ended")
            .map((p) => {
              const time = (at: Date) => format.dateTime(at, { timeStyle: "short", timeZone });
              const label = p.timeSlot && p.endsAt ? `${time(p.startsAt)} – ${time(p.endsAt)}` : time(p.startsAt);
              const full = p.availability === "sold_out";
              return (
                <li key={p.id} className="space-y-1 text-center">
                  {p.sale === "open" ? (
                    <Link
                      href={ROUTES.publicPerformance(event.slug, p.slug)}
                      className={cn(buttonVariants({ variant: full ? "outline" : "default" }), "h-11 w-full tabular-nums")}
                    >
                      {label}
                    </Link>
                  ) : (
                    <span className="block py-1.5 text-sm text-muted-foreground tabular-nums line-through">{label}</span>
                  )}
                  {(p.sale !== "open" || p.availability !== "available") && <SaleBadge sale={p.sale} availability={p.availability} />}
                </li>
              );
            })}
        </ul>
        {day.every((p) => p.sale === "ended") && <p className="text-muted-foreground">{t("noneToOrder")}</p>}
      </div>
    );
  }
  const months = monthsOf([...byDay.keys()]);
  // Dates without a time zone: 2024-01-01 was a Monday, to name the columns.
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)));
  const title = resolveText(event.title, locale, fallback);

  return (
    <div className="max-w-3xl space-y-8">
      <header className="space-y-2">
        <BackLink href={ROUTES.publicEvent(event.slug)}>{t("backToEvent")}</BackLink>
        <h1 className="text-3xl font-bold text-brand-dark">{t("chooseDate")}</h1>
        <p className="text-muted-foreground">
          {title} · {t("chooseDateIntro")}
        </p>
      </header>

      {months.length === 0 && <p className="text-muted-foreground">{t("noneToOrder")}</p>}

      {months.map((month) => (
        <table key={month} className="w-full table-fixed border-collapse text-sm">
          <caption className="pb-2 text-left text-lg font-semibold capitalize">
            {format.dateTime(new Date(`${month}-01T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" })}
          </caption>
          <thead>
            <tr>
              {weekdays.map((d) => (
                <th key={d.getTime()} scope="col" className="border-b p-1 text-center text-xs font-medium text-muted-foreground">
                  <span aria-hidden>{format.dateTime(d, { weekday: "short", timeZone: "UTC" })}</span>
                  <span className="sr-only">{format.dateTime(d, { weekday: "long", timeZone: "UTC" })}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {monthWeeks(month).map((week) => (
              <tr key={week.find(Boolean)}>
                {week.map((day, i) => {
                  const performances = day ? (byDay.get(day) ?? []) : [];
                  return (
                    <td key={day ?? `empty-${i}`} className="h-20 border align-top p-1 max-sm:px-0.5">
                      {day && (
                        <>
                          <span className={performances.length ? "font-semibold" : "text-muted-foreground"}>{Number(day.slice(8))}</span>
                          {performances.length > 0 && (
                            <ul className="mt-1 space-y-1">
                              {slotDays(performances, timeZone).map((slots) => {
                                const p =
                                  slots.find((s) => s.availability === "available") ?? slots.find((s) => s.sale === "open") ?? slots[0]!;
                                const last = slots.at(-1)!;
                                const clock = (at: Date) => format.dateTime(at, { timeStyle: "short", timeZone });
                                const time =
                                  p.timeSlot && last.endsAt ? `${clock(slots[0]!.startsAt)}–${clock(last.endsAt)}` : clock(p.startsAt);
                                return (
                                  <li key={p.id}>
                                    {p.sale === "open" ? (
                                      <Link
                                        href={
                                          p.timeSlot ? ROUTES.publicCalendar(event.slug, day) : ROUTES.publicPerformance(event.slug, p.slug)
                                        }
                                        className="block rounded-sm bg-primary px-1 py-0.5 text-center text-xs text-primary-foreground hover:underline"
                                      >
                                        {time}
                                        <span className="sr-only"> {format.dateTime(p.startsAt, { dateStyle: "full", timeZone })}</span>
                                      </Link>
                                    ) : (
                                      <span className="block text-center text-xs text-muted-foreground line-through">{time}</span>
                                    )}
                                    {(p.sale !== "open" || p.availability !== "available") && (
                                      <span className="mt-0.5 block text-center max-sm:*:h-auto max-sm:*:w-full max-sm:*:border-0 max-sm:*:p-0 max-sm:*:text-[0.625rem] max-sm:*:whitespace-normal max-sm:*:hyphens-auto">
                                        <SaleBadge sale={p.sale} availability={p.availability} />
                                      </span>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
}
