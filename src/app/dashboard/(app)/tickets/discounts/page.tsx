import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { PageHeader } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROUTES } from "@/core/constants";
import { CURRENCY } from "@/core/money";
import { resolveText } from "@/core/text";
import { tableLink } from "@/lib/utils";
import { requireStaffPage } from "@/modules/auth/session";
import { type Discount, listDiscounts } from "@/modules/discounts";
import { getLocaleSettings } from "@/modules/organization/request";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("discounts"))("title") };
}

/** Whether it counts now, as the list says it. */
function statusOf(d: Discount, now: Date) {
  if (!d.active) return "off";
  if (d.validUntil && d.validUntil <= now) return "over";
  if (d.maxUses !== null && d.uses >= d.maxUses) return "usedUp";
  return d.validFrom && d.validFrom > now ? "planned" : "on";
}

export default async function DiscountsPage() {
  await requireStaffPage("events.manage");
  const [t, format, locale, { fallback, timeZone }, discounts] = await Promise.all([
    getTranslations("discounts"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    listDiscounts(),
  ]);
  const now = new Date();
  const day = (at: Date) => format.dateTime(at, { dateStyle: "medium", timeStyle: "short", timeZone });
  const valueOf = (d: Discount) =>
    d.kind === "percentage"
      ? `${d.value}%`
      : t("perTicket", { amount: format.number(d.value / 100, { style: "currency", currency: CURRENCY }) });
  const conditionsOf = (d: Discount) =>
    [
      d.minTickets && t("fromTickets", { count: d.minTickets }),
      d.minDates && t("fromDates", { count: d.minDates }),
      d.maxTicketsPerOrder && t("perOrder", { count: d.maxTicketsPerOrder }),
      !d.allTickets && t("someTickets"),
      d.validFrom && t("from", { date: day(d.validFrom) }),
      d.validUntil && t("until", { date: day(d.validUntil) }),
    ].filter(Boolean);

  return (
    <div className="space-y-8">
      <PageHeader title={t("title")} description={t("description")}>
        <Link href={ROUTES.discountNew} className={buttonVariants()}>
          <PlusIcon />
          {t("add")}
        </Link>
      </PageHeader>
      {discounts.length === 0 ? (
        <p className="text-muted-foreground">{t("empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead>{t("value")}</TableHead>
              <TableHead>{t("conditions")}</TableHead>
              <TableHead className="text-right">{t("uses")}</TableHead>
              <TableHead className="w-28">{t("statusLabel")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {discounts.map((d) => {
              const status = statusOf(d, now);
              return (
                <TableRow key={d.id}>
                  <TableCell className="font-medium">
                    <Link href={ROUTES.discount(d.id)} className={tableLink}>
                      {resolveText(d.name, locale, fallback)}
                    </Link>
                    <div className="text-xs font-normal text-muted-foreground">
                      {d.code ? <span className="font-mono">{d.code}</span> : t("automatic")}
                    </div>
                  </TableCell>
                  <TableCell className="tabular-nums">{valueOf(d)}</TableCell>
                  <TableCell className="whitespace-normal">{conditionsOf(d).join(" · ") || t("noConditions")}</TableCell>
                  <TableCell className="text-right tabular-nums">{d.maxUses === null ? d.uses : `${d.uses} / ${d.maxUses}`}</TableCell>
                  <TableCell>
                    <Badge variant={status === "on" ? "default" : "outline"}>{t(`status.${status}`)}</Badge>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
