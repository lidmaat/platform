import { NativeSelect } from "@/components/ui/native-select";
import { FilterForm } from "@/components/dashboard/filter-form";
import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { z } from "zod";
import { ROUTES } from "@/core/constants";
import { type AuditEvent, AUDIT_PAGE_SIZE, listAuditActors, listAuditEvents } from "@/modules/audit";
import { requireStaffPage } from "@/modules/auth/session";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AUDIT_GROUPS, type AuditChanges, REDACTED } from "@/core/audit";
import { CURRENCY } from "@/core/money";
import { isPlausibleDate } from "@/core/time";
import { can } from "@/core/security/permissions";

// The audit trail (design doc 03 §audit_log): admins and the board. Filters are a plain GET form,
// so a filtered list can be bookmarked or shared.

const Filters = z.object({
  actor: z.uuid().optional().catch(undefined),
  group: z.enum(AUDIT_GROUPS).optional().catch(undefined),
  from: z.iso.date().refine(isPlausibleDate).optional().catch(undefined),
  until: z.iso.date().refine(isPlausibleDate).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("audit");
  return { title: t("metaTitle") };
}

export default async function AuditPage({ searchParams }: PageProps<"/dashboard/settings/audit">) {
  const { role } = await requireStaffPage("audit.view");
  const raw = await searchParams;
  const filters = Filters.parse(Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v || undefined])));
  const [t, format, actors, { events, total }] = await Promise.all([
    getTranslations("audit"),
    getFormatter(),
    listAuditActors(),
    listAuditEvents({ actorUserId: filters.actor, group: filters.group, fromDay: filters.from, untilDay: filters.until }, filters.page),
  ]);
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  const pageLink = (page: number) => {
    const query = new URLSearchParams(
      Object.entries({ ...filters, page: String(page) }).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
    return `${ROUTES.audit}?${query}`;
  };
  // IP addresses are only for whoever manages the installation, not for the whole board.
  const showIp = can(role, "audit.ips");

  return (
    <div className="space-y-8">
      <PageHeader sub title={t("title")} description={t("description")} />

      <FilterForm submitLabel={t("filters.apply")} className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="actor">{t("filters.actor")}</Label>
          <NativeSelect id="actor" name="actor" defaultValue={filters.actor ?? ""}>
            <option value="">{t("filters.everyone")}</option>
            {actors.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="group">{t("filters.group")}</Label>
          <NativeSelect id="group" name="group" defaultValue={filters.group ?? ""}>
            <option value="">{t("filters.everything")}</option>
            {AUDIT_GROUPS.map((g) => (
              <option key={g} value={g}>
                {t(`groups.${g}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="from">{t("filters.from")}</Label>
          <Input id="from" name="from" type="date" defaultValue={filters.from} className="w-40" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="until">{t("filters.until")}</Label>
          <Input id="until" name="until" type="date" defaultValue={filters.until} className="w-40" />
        </div>
        <Link href={ROUTES.audit} className={buttonVariants({ variant: "ghost" })}>
          {t("filters.clear")}
        </Link>
      </FilterForm>

      {events.length === 0 ? (
        <p className="text-muted-foreground">{t("empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-44">{t("when")}</TableHead>
              <TableHead className="w-48">{t("who")}</TableHead>
              <TableHead>{t("what")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event) => (
              <TableRow key={event.id} className="align-top">
                <TableCell className="whitespace-nowrap tabular-nums">
                  {format.dateTime(event.at, { dateStyle: "medium", timeStyle: "short" })}
                </TableCell>
                <TableCell>
                  <Actor event={event} system={t("system")} deleted={t("deletedAccount")} />
                  {showIp && event.ip && <div className="font-mono text-xs text-muted-foreground">{event.ip}</div>}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <div>{t(`actions.${event.action}`, { entity: event.entityLabel ?? "?" })}</div>
                  <Changes changes={event.changes} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {pages > 1 && (
        <nav className="flex items-center gap-3" aria-label={t("pagination")}>
          {filters.page > 1 && (
            <Link href={pageLink(filters.page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {t("previous")}
            </Link>
          )}
          <span className="text-sm text-muted-foreground">{t("page", { page: filters.page, pages })}</span>
          {filters.page < pages && (
            <Link href={pageLink(filters.page + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {t("next")}
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}

function Actor({ event, system, deleted }: { event: AuditEvent; system: string; deleted: string }) {
  if (event.actorType === "system") return <span className="text-muted-foreground">{system}</span>;
  return (
    <span>
      {event.actorName ?? "?"}
      {!event.actorUserId && <span className="text-muted-foreground"> ({deleted})</span>}
    </span>
  );
}

// What changed in one audit row, field by field, in words a board member understands.

export async function Changes({ changes }: { changes: AuditChanges }) {
  const entries = Object.entries(changes);
  if (entries.length === 0) return null;
  const [t, roles, permissions, format] = await Promise.all([
    getTranslations("audit"),
    getTranslations("roles"),
    getTranslations("permissions"),
    getFormatter(),
  ]);

  const label = (key: string) => (t.has(`fields.${key}` as never) ? t(`fields.${key}` as "fields.name") : key);
  const value = (key: string, v: unknown): string => {
    if (v === undefined || v === null || v === "") return t("values.empty");
    if (v === REDACTED) return t("values.hidden");
    if (key.endsWith("FileId") || key === "background") return t("values.image");
    if (key.endsWith("Cents") && typeof v === "number") return format.number(v / 100, { style: "currency", currency: CURRENCY });
    // Before the organization's own roles (M4) a role was stored by its key.
    if (key === "role" && typeof v === "string" && roles.has(v as never)) return roles(v as "admin");
    if (key === "permissions" && Array.isArray(v)) {
      if (v.length === 0) return t("values.empty");
      return v
        .map((p) => (permissions.has(`${p}.label` as never) ? permissions(`${p}.label` as "events.manage.label") : String(p)))
        .join(", ");
    }
    if (typeof v === "boolean") return v ? t("values.yes") : t("values.no");
    // Stored codes (e.g. "box_office_only") in words.
    if (typeof v === "string" && t.has(`values.codes.${v}` as never)) return t(`values.codes.${v}` as "values.empty");
    if (typeof v === "object" && Object.keys(v).length === 0) return t("values.empty");
    if (Array.isArray(v)) return v.join(", ");
    // jsonb sorts the keys, so put an address back in the usual order.
    if (key === "address" && typeof v === "object") {
      const a = v as { street?: string; postalCode?: string; city?: string; country?: string };
      return [a.street, [a.postalCode, a.city].filter(Boolean).join(" "), a.country].filter(Boolean).join(", ");
    }
    if (typeof v === "object")
      return Object.values(v as Record<string, unknown>)
        .filter(Boolean)
        .join(", ");
    return String(v);
  };

  return (
    <ul className="mt-1 space-y-0.5 text-sm text-muted-foreground">
      {entries.map(([key, change]) => (
        <li key={key}>
          <span className="font-medium text-foreground/80">{label(key)}</span>:{" "}
          {"from" in change && (
            <>
              <span className="line-through decoration-muted-foreground/50">{value(key, change.from)}</span> →{" "}
            </>
          )}
          <span>{"to" in change ? value(key, change.to) : t("values.removed")}</span>
        </li>
      ))}
    </ul>
  );
}
