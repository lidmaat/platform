import { NativeSelect } from "@/components/ui/native-select";
import { cn, tableLink } from "@/lib/utils";
import { FilterForm } from "@/components/dashboard/filter-form";
import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { ROUTES } from "@/core/constants";
import { buyersCanOpen } from "@/core/events";
import { can } from "@/core/security/permissions";
import { requireStaffPage } from "@/modules/auth/session";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { resolveText } from "@/core/text";
import { eventChoices, listEvents } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";
import { NewEventDialog } from "./new-event-dialog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("events");
  return { title: t("metaTitle") };
}

export default async function EventsPage({ searchParams }: PageProps<"/dashboard/tickets/events">) {
  const { role } = await requireStaffPage("orders.view");
  const raw = (await searchParams).season;
  const [t, format, locale, { fallback, timeZone }, { seasons }] = await Promise.all([
    getTranslations("events"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    eventChoices(),
  ]);
  const name = (text: Parameters<typeof resolveText>[0]) => resolveText(text, locale, fallback);
  const seasonName = new Map(seasons.map((s) => [s.id, name(s.name)]));
  // en-CA formats as YYYY-MM-DD: the season running today is the one listed first, and the likely one for a new event.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
  const current = seasons.find((s) => s.startsOn <= today && today <= s.endsOn);
  const known = typeof raw === "string" && (raw === "all" || raw === "none" || seasons.some((s) => s.id === raw));
  const selected = known ? raw : (current?.id ?? "all");
  const events = await listEvents(selected === "all" ? {} : { seasonId: selected === "none" ? null : selected });

  return (
    <div className="space-y-8">
      <PageHeader title={t("title")} description={t("description")}>
        {can(role, "events.manage") && (
          <NewEventDialog
            defaultLocale={fallback}
            seasons={seasons.map((s) => ({ id: s.id, name: name(s.name) }))}
            suggestedSeasonId={current?.id ?? null}
          />
        )}
      </PageHeader>

      {seasons.length > 0 && (
        <FilterForm submitLabel={t("filter")} className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-sm font-medium">
            <span className="block">{t("filterSeason")}</span>
            <NativeSelect name="season" defaultValue={selected}>
              <option value="all">{t("allSeasons")}</option>
              {seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  {seasonName.get(s.id)}
                </option>
              ))}
              <option value="none">{t("withoutSeason")}</option>
            </NativeSelect>
          </label>
        </FilterForm>
      )}

      {events.length === 0 ? (
        <p className="text-muted-foreground">{t(selected === "all" ? "empty" : "emptySelection")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("event")}</TableHead>
              <TableHead>{t("dates")}</TableHead>
              <TableHead className="max-md:hidden">{t("season")}</TableHead>
              <TableHead className="w-28 max-md:hidden">{t("statusLabel")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((e) => (
              <TableRow key={e.id} className="relative">
                <TableCell className="font-medium">
                  {/* Stretched over the whole row. */}
                  <Link href={ROUTES.event(e.slug)} className={cn(tableLink, "after:absolute after:inset-0")}>
                    {name(e.title)}
                  </Link>
                  {/* Copies share their title; the address tells them apart. */}
                  <div className="font-mono text-xs font-normal text-muted-foreground max-md:break-all">
                    {buyersCanOpen(e) ? (
                      <a
                        href={ROUTES.publicEvent(e.slug)}
                        target="_blank"
                        rel="noopener"
                        aria-label={`${t("publicPage")}: /e/${e.slug}`}
                        className={cn(tableLink, "relative z-10")}
                      >
                        /e/{e.slug}
                      </a>
                    ) : (
                      `/e/${e.slug}`
                    )}
                  </div>
                  <Badge variant={e.status === "draft" ? "outline" : "default"} className="mt-1 md:hidden">
                    {t(`status.${e.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="tabular-nums">
                  {e.firstStartsAt && e.lastStartsAt
                    ? `${format.dateTimeRange(e.firstStartsAt, e.lastStartsAt, { dateStyle: "medium" })} · ${t("performances", { count: e.performanceCount })}`
                    : t("noPerformances")}
                </TableCell>
                <TableCell className="max-md:hidden">
                  {e.seasonId ? seasonName.get(e.seasonId) : <span className="text-muted-foreground">–</span>}
                </TableCell>
                <TableCell className="max-md:hidden">
                  <Badge variant={e.status === "draft" ? "outline" : "default"}>{t(`status.${e.status}`)}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
