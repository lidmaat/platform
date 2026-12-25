import { BackLink } from "@/components/common/back-link";
import { PageHeader, Section } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ExternalLinkIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { passText } from "@/core/events";
import { isUuid, resolveText } from "@/core/text";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { can } from "@/core/security/permissions";
import { requireStaffPage } from "@/modules/auth/session";
import { getOrderDetail } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { StatusBadge } from "../order-list";
import {
  CancelOrder,
  MailPreview,
  OrderNote,
  RecordRefund,
  RenameTicket,
  ResendTickets,
  ResolveAttention,
  SettleRefund,
} from "./order-actions";

// One order for the staff (design doc 05 §5): what was ordered, who by, how it was paid and what can be done with it.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("orders.detail");
  return { title: t("metaTitle") };
}

export default async function OrderPage({ params }: PageProps<"/dashboard/tickets/orders/[id]">) {
  const { role } = await requireStaffPage("orders.view");
  const { id } = await params;
  const order = isUuid(id) ? await getOrderDetail(id, { withBuyerPage: can(role, "orders.create") }) : null;
  if (!order) notFound();
  const [t, tMap, tEntry, format, localeName, { fallback, timeZone }] = await Promise.all([
    getTranslations("orders.detail"),
    getTranslations("seatMap"),
    getTranslations("public.entry"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const name = (text: Parameters<typeof resolveText>[0]) => resolveText(text, locale, fallback);
  const when = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone });
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  const seatName = (s: NonNullable<(typeof order.lines)[number]["seat"]>) =>
    s.groupKind === "table" ? tMap("tableSeat", { seat: s.label }) : tMap("rowSeat", { row: s.groupLabel, seat: s.label });
  const canRefund = can(role, "orders.refund");
  const canEdit = can(role, "orders.create");
  const attention = order.payments.some((p) => p.needsAttention);
  // A refund through the provider that the provider has not answered about for a while: a person settles it.
  const refundStuck = order.payments.some((p) => p.refunds.some((r) => r.needsAttention));
  // Money that came in and is still to go back: after a cancel, or paid on top of what the order costs.
  const refundDue = order.payments.some((p) => p.refundableCents > 0);
  const mailName = (template: string) => (MAIL_TEMPLATES.has(template) ? t(`mailTemplates.${template as MailTemplate}`) : template);
  const cancellable = order.status === "confirmed" || order.status === "pending_payment";
  const severalDates = new Set(order.tickets.map((tk) => tk.startsAt.getTime())).size > 1;
  // A family ticket is one: it is only cancelled as a whole.
  const units = [
    ...Map.groupBy(
      order.tickets.filter((tk) => tk.status === "valid"),
      (tk) => tk.familyId ?? tk.id,
    ).entries(),
  ];
  const cancellableItems = [
    ...units.map(([key, own]) => {
      const [first] = own as [(typeof own)[number]];
      // The tickets of a flex pass are for one person on several dates, those of a family ticket for several on one.
      const flex = new Set(own.map((tk) => tk.startsAt.getTime())).size > 1;
      const seats = own.flatMap((tk) => (tk.seat ? [seatName(tk.seat)] : [])).join(", ");
      return {
        id: key,
        ticketIds: own.map((tk) => tk.id),
        extraItemIds: [],
        label: seats || name(first.ticketTypeName),
        detail: [
          seats && name(first.ticketTypeName),
          flex ? own.map((tk) => when(tk.startsAt)).join(", ") : first.familyId && own.length > 1 && t("persons", { count: own.length }),
          [...new Set(own.flatMap((tk) => tk.attendeeName ?? []))].join(", "),
        ]
          .filter(Boolean)
          .join(" · "),
        priceCents: own.reduce((sum, tk) => sum + tk.priceCents, 0),
      };
    }),
    ...order.extras.flatMap((e) =>
      e.items
        .filter((i) => i.status === "valid")
        .map((i) => ({
          id: i.id,
          ticketIds: [],
          extraItemIds: [i.id],
          label: name(e.name),
          detail: i.handedOutAt ? t("handedOut", { time: when(i.handedOutAt) }) : t("extras"),
          priceCents: e.unitPriceCents,
        })),
    ),
  ];
  const paidLeftCents = order.payments.reduce((sum, p) => sum + (p.status === "paid" ? p.amountCents - p.refundedCents : 0), 0);

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <BackLink href={ROUTES.orders}>{t("back")}</BackLink>
        <PageHeader title={t("title", { number: order.number })} description={`${order.buyer.firstName} ${order.buyer.lastName}`.trim()}>
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status={order.status} />
            {order.buyerPage && (
              <a href={order.buyerPage} target="_blank" rel="noopener" className={buttonVariants({ variant: "outline", size: "sm" })}>
                <ExternalLinkIcon />
                {t("buyerPage")}
              </a>
            )}
          </div>
        </PageHeader>
      </div>

      {attention && (
        <Alert variant="destructive">
          <AlertTitle>{t("attentionTitle")}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{t("attentionBody")}</p>
            {canRefund && <ResolveAttention id={order.id} />}
          </AlertDescription>
        </Alert>
      )}
      {refundStuck && (
        <Alert variant="destructive">
          <AlertTitle>{t("refundStuckTitle")}</AlertTitle>
          <AlertDescription>{t("refundStuckBody")}</AlertDescription>
        </Alert>
      )}
      {!attention && refundDue && (
        <Alert>
          <AlertDescription>{order.status === "confirmed" ? t("refundDueConfirmed") : t("refundDue")}</AlertDescription>
        </Alert>
      )}

      <Section title={t("buyer")}>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t("buyer")}</dt>
          <dd>
            {order.buyer.firstName} {order.buyer.lastName}
            {order.buyer.email && (
              <a href={`mailto:${order.buyer.email}`} className="block underline-offset-4 hover:underline">
                {order.buyer.email}
              </a>
            )}
          </dd>
          {order.buyer.phone && (
            <>
              <dt className="text-muted-foreground">{t("phone")}</dt>
              <dd>{order.buyer.phone}</dd>
            </>
          )}
          <dt className="text-muted-foreground">{t("language")}</dt>
          <dd>{order.locale.toUpperCase()}</dd>
          <dt className="text-muted-foreground">{t("channel")}</dt>
          <dd>{(await getTranslations("orders.channel"))(order.channel)}</dd>
          <dt className="text-muted-foreground">{t("placed")}</dt>
          <dd>{when(order.createdAt)}</dd>
          {order.confirmedAt && (
            <>
              <dt className="text-muted-foreground">{t("confirmed")}</dt>
              <dd>{when(order.confirmedAt)}</dd>
            </>
          )}
          {order.cancelledAt && (
            <>
              <dt className="text-muted-foreground">{t("cancelled")}</dt>
              <dd>{when(order.cancelledAt)}</dd>
            </>
          )}
          {order.status === "pending_payment" && order.expiresAt && (
            <>
              <dt className="text-muted-foreground">{t("expires")}</dt>
              <dd>{when(order.expiresAt)}</dd>
            </>
          )}
        </dl>
      </Section>

      <Section title={t("lines")}>
        {order.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noLines")}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {order.lines.map((l) => (
              <li key={l.id} className="flex justify-between gap-3 p-3">
                <span>
                  {name(l.eventTitle)}
                  <span className="block text-muted-foreground">
                    {l.passDates ? passText(l.passDates, format, tEntry, timeZone) : when(l.startsAt)}
                  </span>
                  <span className="block text-muted-foreground">
                    {l.seat ? `${seatName(l.seat)} ·` : `${l.quantity} ×`} {name(l.ticketTypeName)}
                    {l.persons > 1 && ` (${t("persons", { count: l.persons })})`}
                  </span>
                </span>
                <span className="tabular-nums">{euros(l.totalCents + l.discountCents)}</span>
              </li>
            ))}
            {order.extras.map((e) => (
              <li key={e.id} className="flex justify-between gap-3 p-3">
                <span>
                  {e.quantity} × {name(e.name)}
                </span>
                <span className="tabular-nums">{euros(e.totalCents)}</span>
              </li>
            ))}
            {order.discounts.map((d, i) => (
              <li key={`discount-${i}`} className="flex justify-between gap-3 p-3">
                <span>
                  {t("discount", { name: name(d.name) })}
                  {d.code && <span className="text-muted-foreground"> ({d.code})</span>}
                </span>
                <span className="tabular-nums">{euros(-d.amountCents)}</span>
              </li>
            ))}
            <li className="flex justify-between gap-3 p-3 font-semibold">
              <span>{t("total")}</span>
              <span className="tabular-nums">{euros(order.totalCents)}</span>
            </li>
          </ul>
        )}
      </Section>

      <Section title={t("tickets")}>
        {order.tickets.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noTickets")}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {order.tickets.map((tk) => (
              <li key={tk.id} className="flex items-center justify-between gap-3 p-3">
                <span>
                  {tk.seat ? seatName(tk.seat) : name(tk.ticketTypeName)}
                  {tk.seat && <span className="text-muted-foreground"> · {name(tk.ticketTypeName)}</span>}
                  {severalDates && !tk.visits && <span className="text-muted-foreground"> · {when(tk.startsAt)}</span>}
                  {tk.attendeeName && <span className="block">{tk.attendeeName}</span>}
                  {tk.visits && (
                    <span className="block text-muted-foreground">
                      {t("visitsLeft", { left: tk.visits.total - tk.visits.used, count: tk.visits.total })}
                    </span>
                  )}
                  {tk.checkedInAt && <span className="block text-muted-foreground">{t("checkedIn", { time: when(tk.checkedInAt) })}</span>}
                </span>
                <span className="flex items-center gap-2">
                  {canEdit && tk.status === "valid" && (tk.asksName || tk.attendeeName) && (
                    <RenameTicket id={tk.id} name={tk.attendeeName ?? `${order.buyer.firstName} ${order.buyer.lastName}`.trim()} />
                  )}
                  <Badge variant={tk.status === "valid" ? "default" : "outline"}>{t(`ticketStatus.${tk.status}`)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {order.extras.some((e) => e.items.length > 0) && (
        <Section title={t("extras")}>
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {order.extras.flatMap((e) =>
              e.items.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 p-3">
                  <span>
                    {name(e.name)}
                    {i.handedOutAt && <span className="block text-muted-foreground">{t("handedOut", { time: when(i.handedOutAt) })}</span>}
                  </span>
                  <Badge variant={i.status === "valid" ? "default" : "outline"}>{t(`ticketStatus.${i.status}`)}</Badge>
                </li>
              )),
            )}
          </ul>
        </Section>
      )}

      <Section title={t("payments")}>
        {order.payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noPayments")}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {order.payments.map((p) => (
              <li key={p.id} className="space-y-2 p-3">
                <div className="flex items-center justify-between gap-3">
                  <span>
                    {t(`providers.${p.provider}`)}
                    <span className="block text-muted-foreground">
                      {p.paidAt ? t("paidAt", { time: when(p.paidAt) }) : when(p.createdAt)}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="tabular-nums">{euros(p.amountCents)}</span>
                    <Badge variant={p.status === "paid" ? "default" : "outline"}>
                      {p.refundedCents === p.amountCents ? t("refunded") : t(`paymentStatus.${p.status}`)}
                    </Badge>
                  </span>
                </div>
                {p.refunds.length > 0 && (
                  <ul className="space-y-1 border-l-2 pl-3 text-muted-foreground">
                    {p.refunds.map((r) => (
                      <li key={r.id} className="flex justify-between gap-3">
                        <span>
                          {t("refundLine", { time: when(r.createdAt), name: r.createdBy ?? "?" })}
                          {r.status !== "done" && (
                            <Badge variant={r.status === "failed" || r.needsAttention ? "destructive" : "outline"} className="ml-2">
                              {t(r.status === "failed" ? "refundFailed" : r.needsAttention ? "refundStuck" : "refundPending")}
                            </Badge>
                          )}
                          {r.reason && <span className="block">{r.reason}</span>}
                          {r.needsAttention && canRefund && <SettleRefund id={order.id} refundId={r.id} amount={euros(r.amountCents)} />}
                        </span>
                        <span className={r.status === "failed" ? "tabular-nums line-through" : "tabular-nums"}>
                          − {euros(r.amountCents)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {canRefund && p.refundableCents > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {p.providerRefunds && (
                      <RecordRefund id={order.id} paymentId={p.id} refundableCents={p.refundableCents} canProviderRefund />
                    )}
                    {/* Paid back some other way (a bank transfer, the provider's own portal): only recorded. */}
                    <RecordRefund id={order.id} paymentId={p.id} refundableCents={p.refundableCents} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t("mails")}>
        {order.mails.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noMails")}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {order.mails.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <span className="min-w-0">
                  {mailName(m.template)}
                  <span className="block break-all text-muted-foreground">{m.toEmail}</span>
                  <span className="block text-muted-foreground">
                    {when(m.sentAt ?? m.createdAt)}
                    {m.resentFromId || m.sentBy ? ` · ${t("mailResentBy", { name: m.sentBy ?? "?" })}` : ""}
                  </span>
                  {m.status === "failed" && m.error && <span className="block text-destructive">{m.error}</span>}
                </span>
                <span className="flex items-center gap-2">
                  {m.hasPreview && <MailPreview id={order.id} mailId={m.id} label={mailName(m.template)} />}
                  <Badge variant={m.status === "sent" ? "default" : m.status === "failed" ? "destructive" : "outline"}>
                    {t(`mailStatus.${m.status}`)}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <OrderNote id={order.id} note={order.internalNote} canEdit={canEdit} />

      {((cancellable && canRefund) || (order.status === "confirmed" && canEdit)) && (
        <div className="flex flex-wrap items-start gap-3">
          {order.status === "confirmed" && canEdit && <ResendTickets id={order.id} defaultEmail={order.buyer.email} />}
          {cancellable && canRefund && (
            <CancelOrder
              id={order.id}
              number={order.number}
              items={cancellableItems}
              paidLeftCents={paidLeftCents}
              refundableCents={order.payments.reduce((sum, p) => sum + p.refundableCents, 0)}
              canRefundViaProvider={order.payments.some((p) => p.status === "paid" && p.providerRefunds && p.amountCents > p.refundedCents)}
            />
          )}
        </div>
      )}
    </div>
  );
}

// The mails that can be about an order; another one shows by its own name.
const ORDER_MAILS = ["orderConfirmed", "orderCancelled", "ticketsCancelled", "orderExpired", "subscriptionRenewal"] as const;
type MailTemplate = (typeof ORDER_MAILS)[number];
const MAIL_TEMPLATES: ReadonlySet<string> = new Set(ORDER_MAILS);
