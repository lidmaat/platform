import { BackLink } from "@/components/common/back-link";
import { ExternalLinkIcon } from "lucide-react";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { TabNav } from "@/components/dashboard/tab-nav";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { buyersCanOpen } from "@/core/events";
import { CURRENCY } from "@/core/money";
import { resolveText } from "@/core/text";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { eventSales } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { loadEvent } from "../load";

// One event (design doc 05 §7): its name, status and numbers on top, and its tabs. Everyone who sees orders sees the
// overview and the orders, the revenue only with reports.view; only who manages events gets the name card and the settings.

export default async function EventLayout({ params, children }: LayoutProps<"/dashboard/tickets/events/[slug]">) {
  await requireStaffPage("orders.view");
  const { slug } = await params;
  const found = await loadEvent(slug);
  const [t, format, locale, { fallback }, sales, canManage, showMoney] = await Promise.all([
    getTranslations("events"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    eventSales(found.id),
    staffCan("events.manage"),
    staffCan("reports.view"),
  ]);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: CURRENCY });
  const numbers: [string, string, string?][] = [
    ...(showMoney
      ? ([
          [
            t("numbers.revenue"),
            euros(sales.revenueCents),
            sales.extrasCents > 0 ? t("numbers.ofExtras", { amount: euros(sales.extrasCents) }) : undefined,
          ],
        ] as [string, string, string?][])
      : []),
    [t("numbers.tickets"), format.number(sales.tickets)],
    [t("numbers.orders"), format.number(sales.orders)],
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <BackLink href={ROUTES.events}>{t("backToList")}</BackLink>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold">{resolveText(found.title, locale, fallback)}</h1>
            <div className="flex flex-wrap items-center gap-3">
              <Badge variant={found.status === "draft" ? "outline" : "default"}>{t(`status.${found.status}`)}</Badge>
              {buyersCanOpen(found) && (
                <a
                  href={ROUTES.publicEvent(found.slug)}
                  target="_blank"
                  rel="noopener"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <ExternalLinkIcon />
                  {t("publicPage")}
                </a>
              )}
            </div>
          </div>
          <dl className="flex gap-6 sm:text-right">
            {numbers.map(([label, value, detail]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground uppercase">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{value}</dd>
                {detail && <dd className="text-xs text-muted-foreground tabular-nums">{detail}</dd>}
              </div>
            ))}
          </dl>
        </div>
      </div>
      <TabNav
        label={t("tabs.label")}
        tabs={[
          { href: ROUTES.event(found.slug), label: t("tabs.overview"), exact: true },
          { href: ROUTES.eventOrders(found.slug), label: t("tabs.orders") },
          { href: ROUTES.eventExtras(found.slug), label: t("tabs.extras") },
          ...(found.waitingList ? [{ href: ROUTES.eventWaitingList(found.slug), label: t("tabs.waitingList") }] : []),
          ...(canManage
            ? [
                { href: ROUTES.eventNameCard(found.slug), label: t("tabs.nameCard") },
                { href: ROUTES.eventSettings(found.slug), label: t("tabs.settings") },
              ]
            : []),
        ]}
      />
      {children}
    </div>
  );
}
