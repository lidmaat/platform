import { PlusIcon } from "lucide-react";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { TabNav } from "@/components/dashboard/tab-nav";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { quietLink } from "@/lib/utils";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { eventSales } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { loadDate } from "../load";
import { ExportMenu } from "./export-menu";

// One date of an event (design doc 05 §7): when, its numbers, "export" and "add an order" on top, and its tabs: the hall, who is
// coming, and (who manages events) blocking seats.

export default async function DateLayout({ params, children }: LayoutProps<"/dashboard/tickets/events/[slug]/[date]">) {
  await requireStaffPage("orders.view");
  const { slug, date } = await params;
  const { event, performance } = await loadDate(slug, date);
  const [t, format, locale, { fallback, timeZone }, sales, canSell, canManage] = await Promise.all([
    getTranslations("events"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    eventSales(event.id),
    staffCan("orders.create"),
    staffCan("events.manage"),
  ]);
  const s = sales.performances.get(performance.id) ?? { tickets: 0, checkedIn: 0, free: 0 };
  const onSale = (event.status === "published" || event.status === "closed") && performance.status === "scheduled";
  const numbers = [
    [t("numbers.tickets"), s.tickets],
    [t("numbers.checkedIn"), s.checkedIn],
    [t("numbers.free"), s.free],
  ] as const;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href={ROUTES.event(event.slug)} className={quietLink}>
          ← {resolveText(event.title, locale, fallback)}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold">
              {format.dateTime(performance.startsAt, {
                weekday: "long",
                day: "numeric",
                month: "long",
                hour: "2-digit",
                minute: "2-digit",
                timeZone,
              })}
              {performance.timeSlot && performance.endsAt && ` – ${format.dateTime(performance.endsAt, { timeStyle: "short", timeZone })}`}
            </h1>
            {performance.status === "cancelled" && <Badge variant="outline">{t("overview.cancelled")}</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <dl className="flex gap-6 text-right">
              {numbers.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground uppercase">{label}</dt>
                  <dd className="text-xl font-semibold tabular-nums">{value === null ? t("numbers.unlimited") : format.number(value)}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2">
              <ExportMenu performanceId={performance.id} eventSlug={event.slug} hasNameCard={event.hasNameCard} canDesign={canManage} />
              {canSell && onSale && (
                <Link href={ROUTES.eventDateSell(event.slug, performance.slug)} className={buttonVariants()}>
                  <PlusIcon />
                  {t("date.addOrder")}
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
      <TabNav
        label={t("tabs.label")}
        tabs={[
          { href: ROUTES.eventDate(event.slug, performance.slug), label: t("date.hall"), exact: true },
          { href: ROUTES.eventDateGuests(event.slug, performance.slug), label: t("date.guests") },
          ...(canManage && performance.seatingPlanId
            ? [{ href: ROUTES.eventDateSeats(event.slug, performance.slug), label: t("date.seats") }]
            : []),
        ]}
      />
      {children}
    </div>
  );
}
