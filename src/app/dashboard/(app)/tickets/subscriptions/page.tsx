import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { PageHeader } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROUTES } from "@/core/constants";
import { can } from "@/core/security/permissions";
import { resolveText } from "@/core/text";
import { tableLink } from "@/lib/utils";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { listSubscriptions } from "@/modules/subscriptions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("subscriptions"))("title") };
}

export default async function SubscriptionsPage() {
  const { role } = await requireStaffPage("orders.view");
  const [t, format, locale, { fallback, timeZone }, subscriptions] = await Promise.all([
    getTranslations("subscriptions"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    listSubscriptions(),
  ]);
  const day = (at: Date) => format.dateTime(at, { dateStyle: "medium", timeZone });

  return (
    <div className="space-y-8">
      <PageHeader title={t("title")} description={t("description")}>
        {can(role, "events.manage") && (
          <Link href={ROUTES.subscriptionNew} className={buttonVariants()}>
            <PlusIcon />
            {t("add")}
          </Link>
        )}
      </PageHeader>
      {subscriptions.length === 0 ? (
        <p className="text-muted-foreground">{t("empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead>{t("dates")}</TableHead>
              <TableHead className="text-right">{t("sold")}</TableHead>
              <TableHead className="w-28">{t("statusLabel")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {subscriptions.map((s) => (
              <TableRow key={s.id}>
                <TableCell className="font-medium">
                  <Link href={ROUTES.subscription(s.slug)} className={tableLink}>
                    {resolveText(s.name, locale, fallback)}
                  </Link>
                  <div className="font-mono text-xs font-normal text-muted-foreground">/s/{s.slug}</div>
                </TableCell>
                <TableCell className="tabular-nums">
                  {s.firstStartsAt && s.lastStartsAt && `${day(s.firstStartsAt)} – ${day(s.lastStartsAt)} · `}
                  {t("dateCount", { count: s.dates })}
                </TableCell>
                <TableCell className="text-right tabular-nums">{s.sold}</TableCell>
                <TableCell>
                  <Badge variant={s.status === "published" ? "default" : "outline"}>{t(`status.${s.status}`)}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
