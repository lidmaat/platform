import { type Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Section } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROUTES } from "@/core/constants";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import { listWaiting } from "@/modules/waiting-list";
import { loadEvent } from "../../load";
import { RemoveWaiting } from "./remove-waiting";

// Who waits for a place, per sold-out date in the order they came, and what became of them.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("tabs.waitingList") };
}

export default async function EventWaitingListPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/waiting-list">) {
  await requireStaffPage("orders.view");
  const found = await loadEvent((await params).slug);
  const [t, format, { timeZone }, rows, canRemove] = await Promise.all([
    getTranslations("events.waitingList"),
    getFormatter(),
    getLocaleSettings(),
    listWaiting(found.id),
    staffCan("orders.create"),
  ]);
  const when = (at: Date) => format.dateTime(at, { dateStyle: "medium", timeStyle: "short", timeZone });
  const dates = [...Map.groupBy(rows, (r) => r.performanceId).entries()];

  return (
    <div className="space-y-10">
      <p className="text-sm text-muted-foreground">{t("intro", { hours: found.offerHours })}</p>
      {dates.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      {dates.map(([id, list]) => {
        const date = when(list[0]!.startsAt);
        return (
          <Section key={id} title={date} description={t("count", { count: list.filter((r) => r.standing === "waiting").length })}>
            <Table>
              <caption className="sr-only">{date}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("name")}</TableHead>
                  <TableHead className="text-right">{t("quantity")}</TableHead>
                  <TableHead>{t("since")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t("actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((r) => {
                  const name = `${r.firstName} ${r.lastName}`;
                  return (
                    <TableRow key={r.id}>
                      <TableHead scope="row" className="h-auto p-2">
                        {name}
                        <a href={`mailto:${r.email}`} className="block font-normal text-muted-foreground hover:underline">
                          {r.email}
                        </a>
                      </TableHead>
                      <TableCell className="text-right tabular-nums">{r.quantity}</TableCell>
                      <TableCell>{when(r.createdAt)}</TableCell>
                      <TableCell>
                        <Badge variant={r.standing === "waiting" || r.standing === "offered" ? "default" : "outline"}>
                          {t(`standing.${r.standing}`)}
                        </Badge>
                        {r.offerUntil && (
                          <span className="block text-sm text-muted-foreground">{t("offeredUntil", { until: when(r.offerUntil) })}</span>
                        )}
                        {r.orderId && (
                          <Link href={ROUTES.adminOrder(r.orderId)} className="block text-sm underline underline-offset-4">
                            {t("toOrder")}
                          </Link>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {canRemove && (r.standing === "waiting" || r.standing === "offered") && <RemoveWaiting id={r.id} name={name} />}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Section>
        );
      })}
    </div>
  );
}
