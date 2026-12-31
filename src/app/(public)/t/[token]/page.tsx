import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { renderSVG } from "uqr";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { OrderLive } from "@/components/public/order-live";
import { RenameTicket } from "@/components/public/rename-ticket";
import { PayButton } from "@/components/public/pay-button";
import { TicketQr } from "@/components/public/ticket-qr";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { entryText, type PassDate, passText } from "@/core/events";
import { resolveText } from "@/core/text";
import { cn } from "@/lib/utils";
import { findOrder, TOKEN_PATTERN } from "@/modules/orders";
import { getLocaleSettings, getOrganization } from "@/modules/organization/request";

// The buyer's order (design doc 05 §3, step 7), by its secret. Whoever has the link sees it, so it is
// kept out of search engines and sends no referrer to the sites it links to. While the order waits
// for payment, or has tickets or extras still to scan, the page follows it live.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.order");
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

// Made here from the signed text, as an image: nothing in it can run, and the QR code is there without script.
const qrImage = (text: string) => `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(text, { border: 1 }))}`;

export default async function OrderPage({ params }: PageProps<"/t/[token]">) {
  await connection();
  const { token } = await params;
  const order = TOKEN_PATTERN.test(token) ? await findOrder(token) : null;
  if (!order) notFound();
  const [t, tPublic, tMap, tEntry, localeName, format, { fallback, timeZone }, org] = await Promise.all([
    getTranslations("public.order"),
    getTranslations("public"),
    getTranslations("seatMap"),
    getTranslations("public.entry"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
    getOrganization(),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const name = (text: Parameters<typeof resolveText>[0]) => resolveText(text, locale, fallback);
  const when = (startsAt: Date) => format.dateTime(startsAt, { dateStyle: "full", timeStyle: "short", timeZone });
  const dateOf = (l: { startsAt: Date; passDates: PassDate[] | null }) =>
    l.passDates ? passText(l.passDates, format, tEntry, timeZone) : when(l.startsAt);
  const euros = (cents: number) => (cents === 0 ? t("free") : format.number(cents / 100, { style: "currency", currency: "EUR" }));
  const seatName = (seat: NonNullable<(typeof order.lines)[number]["seat"]>) =>
    seat.groupKind === "table" ? tMap("tableSeat", { seat: seat.label }) : tMap("rowSeat", { row: seat.groupLabel, seat: seat.label });
  // The deadline the buyer sees is the payment's own end, not the (longer) hold of the seats behind it.
  const payDeadline = order.payment?.expiresAt ?? order.expiresAt;
  const now = new Date();
  const status = {
    // A time of day will do for the usual minutes; places from a waiting list are kept for longer.
    pending_payment: payDeadline
      ? t("pendingPaymentUntil", {
          time: format.dateTime(payDeadline, {
            ...(payDeadline.getTime() - now.getTime() > 12 * 3600_000 && { dateStyle: "long" }),
            timeStyle: "short",
            timeZone,
          }),
        })
      : t("pendingPayment"),
    confirmed: t("confirmed"),
    expired: t("expired"),
    cancelled: t("cancelled"),
    cart: "",
  }[order.status];
  const extraItems = order.extras.flatMap((e) => e.items);
  const [line] = order.lines;
  const page = line && (line.subscriptionSlug ? ROUTES.publicSubscription(line.subscriptionSlug) : ROUTES.publicEvent(line.eventSlug));
  const paymentProblem = (
    { failed: t("paymentFailed"), cancelled: t("paymentCancelled"), expired: t("paymentExpired") } as Partial<Record<string, string>>
  )[order.payment?.status ?? ""];
  // Only a payment that is still running counts as active: one whose time is over is not offered again.
  const livePayment =
    order.payment && order.payment.status === "pending" && order.payment.expiresAt && order.payment.expiresAt > now
      ? { checkoutUrl: order.payment.checkoutUrl, qrPayload: order.payment.qrPayload }
      : null;

  return (
    <>
      {(order.status === "pending_payment" ||
        order.tickets.some((ticket) => ticket.valid && !ticket.usedUp) ||
        extraItems.some((e) => e.valid && !e.handedOutAt)) && <OrderLive token={token} />}
      <div className="max-w-2xl space-y-6">
        <header className="space-y-1">
          <h1 className="text-3xl font-bold text-brand-dark">{t("title", { number: order.number })}</h1>
          <p className="text-muted-foreground">
            {order.buyerEmail
              ? t("orderedBy", { name: order.buyerName, email: order.buyerEmail })
              : t("orderedByName", { name: order.buyerName })}
          </p>
        </header>
        <div role="status" className="space-y-3 rounded-xl border bg-card p-4">
          <p>{status}</p>
          {/* A box office sale may have no address. */}
          {order.status === "confirmed" && order.buyerEmail && (
            <p className="text-sm text-muted-foreground">{t("mailed", { email: order.buyerEmail })}</p>
          )}
          {order.tickets.length > 0 && (
            <a href="#tickets" className="inline-block py-0.5 text-sm underline underline-offset-2">
              {t("toTickets")}
            </a>
          )}
          {(order.status === "expired" || order.status === "cancelled") && page && (
            <Link href={page} className={buttonVariants({ variant: "outline" })}>
              {t(line.subscriptionSlug ? "backToSubscription" : "backToEvent")}
            </Link>
          )}
        </div>

        {order.status === "pending_payment" && (
          <div className="space-y-3">
            {paymentProblem && (
              <p role="alert" className="rounded-xl border border-destructive/40 bg-card p-4 text-sm">
                {paymentProblem}
              </p>
            )}
            <PayButton key={`${order.payment?.status}:${order.payment?.checkoutUrl}`} token={token} live={livePayment} />
          </div>
        )}

        {order.lines.length > 0 && (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {order.lines.map((l, i) => (
              <li key={i} className="flex justify-between gap-3 px-4 py-3">
                <span>
                  {name(l.eventTitle)}
                  <span className="block text-muted-foreground">{dateOf(l)}</span>
                  <span className="block text-muted-foreground">
                    {l.seat ? `${seatName(l.seat)} ·` : `${l.quantity} ×`} {name(l.ticketTypeName)}
                    {l.persons > 1 && ` (${tPublic("persons", { count: l.persons })})`}
                  </span>
                </span>
                <span>{euros(l.priceCents)}</span>
              </li>
            ))}
            {order.extras.map((e, i) => (
              <li key={`extra-${i}`} className="flex justify-between gap-3 px-4 py-3">
                <span>
                  {e.quantity} × {name(e.name)}
                </span>
                <span>{euros(e.priceCents)}</span>
              </li>
            ))}
            {order.discounts.map((d, i) => (
              <li key={`discount-${i}`} className="flex justify-between gap-3 px-4 py-3">
                <span>
                  {name(d.name)}
                  {d.code && <span className="text-muted-foreground"> ({d.code})</span>}
                </span>
                <span>{euros(-d.amountCents)}</span>
              </li>
            ))}
            {order.status !== "expired" && (
              <li className="flex justify-between gap-3 px-4 py-3 text-base font-semibold">
                <span>{t("total")}</span>
                <span>{euros(order.totalCents)}</span>
              </li>
            )}
          </ul>
        )}

        {order.tickets.length > 0 && (
          <section aria-labelledby="tickets" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="tickets" className="text-xl font-semibold">
                {t("tickets")}
              </h2>
              <a href={ROUTES.orderTicketsPdf(token)} className={buttonVariants({ variant: "outline" })}>
                {t("downloadPdf")}
              </a>
            </div>
            <ul className="grid gap-3 sm:grid-cols-2">
              {order.tickets.map((ticket, i) => (
                <li
                  key={ticket.code}
                  className={cn("space-y-1 rounded-xl border bg-card p-4 text-sm", !ticket.valid && "text-muted-foreground")}
                >
                  <h3 className="font-semibold">{t("ticketOf", { number: i + 1, count: order.tickets.length })}</h3>
                  {ticket.valid ? (
                    <TicketQr
                      src={qrImage(ticket.qr)}
                      name={t("ticketOf", { number: i + 1, count: order.tickets.length })}
                      alt={t("ticketQr", { number: i + 1, count: order.tickets.length })}
                      used={ticket.usedUp ? t("scanned") : null}
                    />
                  ) : (
                    <p className="font-semibold text-destructive">{t("ticketCancelled")}</p>
                  )}
                  {ticket.attendeeName && <p className="font-semibold">{ticket.attendeeName}</p>}
                  {ticket.canRename && <RenameTicket token={token} code={ticket.code} name={ticket.attendeeName ?? order.buyerName} />}
                  <p className="font-semibold">{name(ticket.eventTitle)}</p>
                  <p>{dateOf(ticket)}</p>
                  <p>
                    {ticket.seat ? `${seatName(ticket.seat)} · ` : ""}
                    {name(ticket.ticketTypeName)}
                  </p>
                  {ticket.visits && (
                    <p className="font-semibold">
                      {tPublic("visitsLeft", { left: ticket.visits.total - ticket.visits.used, count: ticket.visits.total })}
                    </p>
                  )}
                  {!ticket.passDates && entryText(ticket, tEntry) && <p>{entryText(ticket, tEntry)}</p>}
                  <p className="font-mono text-xs text-muted-foreground">{t("code", { code: ticket.code })}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {extraItems.length > 0 && (
          <section aria-labelledby="extras" className="space-y-3">
            <h2 id="extras" className="text-xl font-semibold">
              {t("extras")}
            </h2>
            <p className="text-sm text-muted-foreground">{t("extrasHint")}</p>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {extraItems.map((e) => (
                <li key={e.code} className={cn("space-y-1 rounded-xl border bg-card p-4 text-sm", !e.valid && "text-muted-foreground")}>
                  {e.valid && (
                    <TicketQr
                      small
                      src={qrImage(e.qr)}
                      name={name(e.name)}
                      alt={t("extraQr", { name: name(e.name) })}
                      used={e.handedOutAt ? t("extraHandedOut") : null}
                    />
                  )}
                  <p className="font-semibold hyphens-auto wrap-break-word">{name(e.name)}</p>
                  {!e.valid && <p className="text-destructive">{t("extraCancelled")}</p>}
                  <p className="font-mono text-xs text-muted-foreground">{t("code", { code: e.code })}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {org?.contactEmail && (
          <p className="text-sm text-muted-foreground">
            {t.rich("contact", {
              email: org.contactEmail,
              link: (chunks) => (
                <a
                  href={`mailto:${org.contactEmail}?subject=${encodeURIComponent(t("title", { number: order.number }))}`}
                  className="underline underline-offset-2"
                >
                  {chunks}
                </a>
              ),
            })}
          </p>
        )}
      </div>
    </>
  );
}
