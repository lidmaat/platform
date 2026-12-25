import { type Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Section } from "@/components/dashboard/page-parts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { listExtras } from "@/modules/events";
import { extraBuyers } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { loadEvent } from "../../load";
import { ExtraList } from "./extra-list";

// What is sold next to the tickets of an event, and who bought it: to prepare and hand it out.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("tabs.extras") };
}

export default async function EventExtrasPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/extras">) {
  await requireStaffPage("orders.view");
  const found = await loadEvent((await params).slug);
  const [t, format, locale, { enabled, fallback }, extras, buyers, canManage, showMoney] = await Promise.all([
    getTranslations("events.extras"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    listExtras(found.id),
    extraBuyers(found.id),
    staffCan("events.manage"),
    staffCan("reports.view"),
  ]);

  return (
    <div className="space-y-10">
      <ExtraList
        eventId={found.id}
        extras={showMoney ? extras : extras.map((e) => ({ ...e, revenueCents: null }))}
        canManage={canManage}
        locales={enabled}
        defaultLocale={fallback}
      />
      <Section title={t("buyers")}>
        {buyers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noBuyers")}</p>
        ) : (
          <Table>
            <caption className="sr-only">{t("buyers")}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("buyer")}</TableHead>
                <TableHead>{t("order")}</TableHead>
                <TableHead>{t("extra")}</TableHead>
                <TableHead className="text-right">{t("quantity")}</TableHead>
                <TableHead className="text-right">{t("handedOut")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {buyers.map((b, i) => (
                <TableRow key={i}>
                  <TableHead scope="row" className="h-auto p-2">
                    {b.buyerName}
                  </TableHead>
                  <TableCell>
                    <Link href={ROUTES.adminOrder(b.orderId)} className="underline underline-offset-4">
                      {b.orderNumber}
                    </Link>
                  </TableCell>
                  <TableCell>{resolveText(b.extraName, locale, fallback)}</TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(b.quantity)}</TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(b.handedOut)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </div>
  );
}
