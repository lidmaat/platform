import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { z } from "zod";
import { FilterForm } from "@/components/dashboard/filter-form";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROUTES } from "@/core/constants";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { ORDER_STATUSES } from "@/core/orders";
import { resolveText } from "@/core/text";
import { listOrders, ORDER_PAGE_SIZE } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { StatusBadge } from "./status-badge";

// The list of orders with its filters (design doc 05 §5), on the orders page and on an event's Orders tab. The filters are a
// plain GET form, so a filtered list can be bookmarked or shared.

const STATUSES = ORDER_STATUSES.filter((s) => s !== "cart") as [Exclude<(typeof ORDER_STATUSES)[number], "cart">, ...never[]];
const Filters = z.object({
  q: z.string().trim().max(100).optional().catch(undefined),
  status: z.enum(STATUSES).optional().catch(undefined),
  attention: z.literal("true").optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type OrderListFilters = z.infer<typeof Filters>;

/** The filters from a page's search params; anything odd is left out, not an error. */
export function readOrderFilters(raw: Record<string, string | string[] | undefined>): OrderListFilters {
  return Filters.parse(Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v || undefined])));
}

/** `basePath`: where the form and the page links go. With `eventId` only that event's orders, without its column. */
export async function OrderList({ filters, basePath, eventId }: { filters: OrderListFilters; basePath: string; eventId?: string }) {
  const [t, format, localeName, { fallback }, { orders, total }] = await Promise.all([
    getTranslations("orders"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    listOrders({ q: filters.q, status: filters.status, attention: filters.attention === "true", eventId }, filters.page),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const euros = (cents: number) => (cents === 0 ? t("free") : format.number(cents / 100, { style: "currency", currency: "EUR" }));
  const pages = Math.max(1, Math.ceil(total / ORDER_PAGE_SIZE));
  const pageLink = (page: number) => {
    const query = new URLSearchParams(
      Object.entries({ ...filters, page: String(page) }).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
    return `${basePath}?${query}`;
  };

  return (
    <div className="space-y-6">
      <FilterForm action={basePath} submitLabel={t("filters.apply")} className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="q">{t("filters.search")}</Label>
          <Input id="q" name="q" type="search" defaultValue={filters.q} placeholder={t("filters.placeholder")} className="w-64" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="status">{t("filters.status")}</Label>
          <NativeSelect id="status" name="status" defaultValue={filters.status ?? ""}>
            <option value="">{t("filters.all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" name="attention" value="true" defaultChecked={filters.attention === "true"} />
          {t("filters.attention")}
        </label>
        <Link href={basePath} className={buttonVariants({ variant: "ghost" })}>
          {t("filters.clear")}
        </Link>
      </FilterForm>

      {orders.length === 0 ? (
        <p className="text-muted-foreground">{t("empty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.number")}</TableHead>
              <TableHead>{t("columns.buyer")}</TableHead>
              {!eventId && <TableHead>{t("columns.event")}</TableHead>}
              <TableHead className="text-right">{t("columns.total")}</TableHead>
              <TableHead>{t("columns.status")}</TableHead>
              <TableHead>{t("columns.placed")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.map((o) => (
              <TableRow key={o.id}>
                <TableCell>
                  <Link href={ROUTES.adminOrder(o.id)} className="font-medium underline-offset-4 hover:underline">
                    {o.number}
                  </Link>
                </TableCell>
                <TableCell>
                  {o.buyerName}
                  <span className="block text-xs text-muted-foreground">{o.buyerEmail}</span>
                </TableCell>
                {!eventId && <TableCell>{o.eventTitle ? resolveText(o.eventTitle, locale, fallback) : "–"}</TableCell>}
                <TableCell className="text-right tabular-nums">{euros(o.totalCents)}</TableCell>
                <TableCell className="space-x-1 whitespace-nowrap">
                  <StatusBadge status={o.status} />
                  {o.needsAttention && <Badge variant="destructive">{t("attentionBadge")}</Badge>}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {format.dateTime(o.createdAt, { dateStyle: "medium", timeStyle: "short" })}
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
