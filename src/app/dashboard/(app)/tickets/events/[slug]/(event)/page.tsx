import { type Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ROUTES } from "@/core/constants";
import { slotDays } from "@/core/events";
import { resolveText } from "@/core/text";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { eventChoices } from "@/modules/events";
import { eventSales } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { loadEvent, peekEvent } from "../load";

// The overview of an event: its dates, each with what is sold, in and free. A date leads to its hall.

export async function generateMetadata({ params }: PageProps<"/dashboard/tickets/events/[slug]">): Promise<Metadata> {
  if (!(await staffCan("orders.view"))) return {};
  const [found, locale, { fallback }] = await Promise.all([peekEvent((await params).slug), getLocale(), getLocaleSettings()]);
  return { title: found ? resolveText(found.title, locale, fallback) : undefined };
}

export default async function EventOverviewPage({ params }: PageProps<"/dashboard/tickets/events/[slug]">) {
  await requireStaffPage("orders.view");
  const found = await loadEvent((await params).slug);
  const [t, format, locale, { fallback, timeZone }, sales, { venues }, canManage] = await Promise.all([
    getTranslations("events"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    eventSales(found.id),
    eventChoices(),
    staffCan("events.manage"),
  ]);
  const venueName = new Map(venues.map((v) => [v.id, v.name]));

  if (found.performances.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("overview.noDates")}{" "}
        {canManage && (
          <Link href={ROUTES.eventSettings(found.slug)} className="underline underline-offset-4">
            {t("overview.addDates")}
          </Link>
        )}
      </p>
    );
  }

  const dateRow = (p: (typeof found.performances)[number]) => {
    const s = sales.performances.get(p.id) ?? { tickets: 0, checkedIn: 0, free: 0 };
    return (
      <li key={p.id}>
        <Link href={ROUTES.eventDate(found.slug, p.slug)} className="flex items-center gap-4 p-4 hover:bg-muted/50">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-1">
            <span className="min-w-48 flex-1">
              <span className="font-medium">
                {format.dateTime(p.startsAt, {
                  weekday: "short",
                  day: "numeric",
                  month: "long",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone,
                })}
              </span>
              <span className="block text-sm text-muted-foreground">
                {[p.venueId ? venueName.get(p.venueId) : null, resolveText(p.label, locale, fallback) || null].filter(Boolean).join(" · ")}
              </span>
            </span>
            {p.status === "cancelled" ? (
              <Badge variant="outline">{t("overview.cancelled")}</Badge>
            ) : (
              <span className="text-sm text-muted-foreground tabular-nums">
                {t("overview.counts", { tickets: s.tickets, checkedIn: s.checkedIn, free: s.free ?? t("numbers.unlimited") })}
              </span>
            )}
          </span>
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
      </li>
    );
  };

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("overview.dates")}</h2>
      <ul className="divide-y rounded-xl border bg-card">
        {slotDays(found.performances, timeZone).map((slots) => {
          if (slots.length === 1) return dateRow(slots[0]!);
          const sold = slots.map((p) => sales.performances.get(p.id) ?? { tickets: 0, checkedIn: 0, free: 0 });
          const sum = (of: (s: (typeof sold)[number]) => number) => sold.reduce((n, s) => n + of(s), 0);
          return (
            <li key={slots[0]!.id}>
              <details>
                <summary className="flex cursor-pointer items-center gap-4 p-4 hover:bg-muted/50">
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-1">
                    <span className="min-w-48 flex-1 font-medium">
                      {format.dateTime(slots[0]!.startsAt, { weekday: "short", day: "numeric", month: "long", timeZone })}
                      <span className="block text-sm font-normal text-muted-foreground">
                        {t("overview.slots", { count: slots.length })}
                      </span>
                    </span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {t("overview.counts", {
                        tickets: sum((s) => s.tickets),
                        checkedIn: sum((s) => s.checkedIn),
                        free: sold.some((s) => s.free === null) ? t("numbers.unlimited") : sum((s) => s.free ?? 0),
                      })}
                    </span>
                  </span>
                  <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </summary>
                <ul className="divide-y border-t pl-4">{slots.map(dateRow)}</ul>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
