import { BackLink } from "@/components/common/back-link";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { SaleBadge } from "@/components/public/availability";
import { monthsOf, monthWeeks } from "@/core/calendar";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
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

export async function generateMetadata({ params }: PageProps<"/e/[slug]/calendar">): Promise<Metadata> {
  const [event, locale, { fallback }, t] = await Promise.all([
    params.then((p) => load(p.slug)),
    getLocale(),
    getLocaleSettings(),
    getTranslations("public"),
  ]);
  return { title: `${t("chooseDate")} · ${resolveText(event.title, locale, fallback)}` };
}

// "Choose a date" (design doc 05 §3): the performances of the event on a calendar, a month at a time.
// With one date left to order there is nothing to choose: straight to that performance.
export default async function CalendarPage({ params }: PageProps<"/e/[slug]/calendar">) {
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
  const months = monthsOf([...byDay.keys()]);
  // Dates without a time zone: 2024-01-01 was a Monday, to name the columns.
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)));
  const title = resolveText(event.title, locale, fallback);

  return (
    <div className="mx-auto max-w-3xl space-y-8">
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
                  <abbr title={format.dateTime(d, { weekday: "long", timeZone: "UTC" })} className="no-underline">
                    {format.dateTime(d, { weekday: "short", timeZone: "UTC" })}
                  </abbr>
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
                    <td key={day ?? `empty-${i}`} className="h-20 border align-top p-1">
                      {day && (
                        <>
                          <span className={performances.length ? "font-semibold" : "text-muted-foreground"}>{Number(day.slice(8))}</span>
                          <ul className="mt-1 space-y-1">
                            {performances.map((p) => {
                              const time = format.dateTime(p.startsAt, { timeStyle: "short", timeZone });
                              return (
                                <li key={p.id}>
                                  {p.sale === "open" ? (
                                    <Link
                                      href={ROUTES.publicPerformance(event.slug, p.slug)}
                                      className="block rounded bg-primary px-1 py-0.5 text-center text-xs text-primary-foreground hover:underline"
                                    >
                                      {time}
                                      <span className="sr-only"> {format.dateTime(p.startsAt, { dateStyle: "full", timeZone })}</span>
                                    </Link>
                                  ) : (
                                    <span className="block text-center text-xs text-muted-foreground line-through">{time}</span>
                                  )}
                                  {(p.sale !== "open" || p.availability !== "available") && (
                                    <span className="mt-0.5 block text-center">
                                      <SaleBadge sale={p.sale} availability={p.availability} />
                                    </span>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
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
