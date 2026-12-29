import { Document, Page, Rect, StyleSheet, Svg, Text, View } from "@react-pdf/renderer";
import { createFormatter, createTranslator } from "use-intl/core";
import { entryText, passText } from "@/core/events";
import { encode } from "uqr";
import type { Locale } from "@/core/locale";
import { brandPalette, DEFAULT_BRAND_COLOR } from "@/core/organization";
import { PRINT_COLORS } from "@/core/print-colors";
import { resolveText } from "@/core/text";
import en from "@/i18n/messages/en.json";
import nl from "@/i18n/messages/nl.json";
import { displayName, getOrganization } from "@/modules/organization";
import { pdfFont } from "./pdf-fonts";
import { pdfKey, renderPdf } from "./render-pdf";
import { findOrder, type OrderExtraView, type OrderTicketView } from "./view";

// The tickets of a confirmed order as one PDF, a page per ticket (design doc 02 §2.12): what the buyer prints
// or shows on a phone. Built here with react-pdf (no browser needed) and used by the download on the
// order page and by the confirmation mail. Dark on white (PRINT_COLORS, as the web pages), so it prints on any printer; the organization's colour
// (as on its buyer pages and mails) only for a bar on top and its name.

const MESSAGES = { nl, en };
const QR_SIZE = 190;
const EXTRA_QR_SIZE = 110;

/** `text`: everything the PDF shows, so it has one look also when a name needs the embedded font. */
const stylesFor = (text: string) => {
  const bold = pdfFont("Helvetica-Bold", text);
  return StyleSheet.create({
    page: { padding: 40, fontFamily: pdfFont("Helvetica", text), fontSize: 11, color: PRINT_COLORS.ink },
    card: { borderWidth: 1, borderTopWidth: 6, borderColor: PRINT_COLORS.line, borderRadius: 8, padding: 24 },
    organization: { fontSize: 10, fontFamily: bold, marginBottom: 6 },
    title: { fontSize: 24, fontFamily: bold, marginBottom: 14 },
    line: { marginBottom: 4 },
    strong: { fontFamily: bold },
    qr: { marginTop: 24, alignItems: "center" },
    code: { marginTop: 8, fontFamily: "Courier", fontSize: 9, color: PRINT_COLORS.muted },
    hint: { marginTop: 18, fontSize: 9, color: PRINT_COLORS.muted, textAlign: "center" },
    extras: { flexDirection: "row", flexWrap: "wrap", marginTop: 10 },
    extra: { width: "33%", alignItems: "center", marginBottom: 20, paddingHorizontal: 6 },
    extraName: { marginTop: 6, textAlign: "center", fontFamily: bold },
    footer: { marginTop: 14, fontSize: 9, color: PRINT_COLORS.muted },
  });
};

function QrCode({ text, width = QR_SIZE }: { text: string; width?: number }) {
  const { data, size } = encode(text, { ecc: "M", border: 0 });
  const cell = width / size;
  return (
    <Svg width={width} height={width} viewBox={`0 0 ${width} ${width}`}>
      <Rect x={0} y={0} width={width} height={width} fill="#fff" />
      {data.flatMap((row, y) =>
        row.map((on, x) =>
          on ? <Rect key={`${x}-${y}`} x={x * cell} y={y * cell} width={cell + 0.2} height={cell + 0.2} fill="#000" /> : null,
        ),
      )}
    </Svg>
  );
}

type Content = {
  organization: string;
  /** The organization's colour, readable on white (brandPalette). */
  brand: string;
  number: string;
  buyerName: string;
  locale: Locale;
  fallback: Locale;
  timeZone: string;
  tickets: OrderTicketView[];
  extras: OrderExtraView[];
};

function TicketsDocument({ organization, brand, number, buyerName, locale, fallback, timeZone, tickets, extras }: Content) {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "ticketPdf" });
  const tEntry = createTranslator({ locale, messages: MESSAGES[locale], namespace: "public.entry" });
  const format = createFormatter({ locale, timeZone });
  const date = (d: Date, style: "full" | "short") =>
    new Intl.DateTimeFormat(
      locale,
      style === "full" ? { dateStyle: "full", timeStyle: "short", timeZone } : { timeStyle: "short", timeZone },
    ).format(d);
  const seatName = (s: NonNullable<OrderTicketView["seat"]>) =>
    s.groupKind === "table" ? t("tableSeat", { table: s.groupLabel, seat: s.label }) : t("rowSeat", { row: s.groupLabel, seat: s.label });
  const total = tickets.length;
  const styles = stylesFor(JSON.stringify([organization, buyerName, tickets, extras]));
  return (
    <Document title={t("document", { number })} author={organization} creator="Lidmaat" language={locale}>
      {tickets.map((ticket, i) => (
        <Page key={ticket.code} size="A4" style={styles.page}>
          <View style={[styles.card, { borderTopColor: brand }]}>
            <Text style={[styles.organization, { color: brand }]}>{organization}</Text>
            <Text style={styles.title}>{resolveText(ticket.eventTitle, locale, fallback)}</Text>
            {ticket.attendeeName && <Text style={[styles.line, styles.strong]}>{ticket.attendeeName}</Text>}
            <Text style={styles.line}>
              {ticket.passDates ? passText(ticket.passDates, format, tEntry, timeZone) : date(ticket.startsAt, "full")}
            </Text>
            {!ticket.passDates && ticket.doorsOpenAt && (
              <Text style={styles.line}>{t("doors", { time: date(ticket.doorsOpenAt, "short") })}</Text>
            )}
            {ticket.venueName && <Text style={styles.line}>{ticket.venueName}</Text>}
            <Text style={[styles.line, styles.strong]}>
              {ticket.visits ? t("visits", { count: ticket.visits.total }) : ticket.seat ? seatName(ticket.seat) : t("noSeat")}
            </Text>
            <Text style={styles.line}>{resolveText(ticket.ticketTypeName, locale, fallback)}</Text>
            {!ticket.passDates && entryText(ticket, tEntry) && (
              <Text style={[styles.line, styles.strong]}>{entryText(ticket, tEntry)}</Text>
            )}
            <View style={styles.qr}>
              <QrCode text={ticket.qr} />
              <Text style={styles.code}>{ticket.code}</Text>
            </View>
            <Text style={styles.hint}>{t("hint")}</Text>
          </View>
          <Text style={styles.footer}>
            {t("order", { number })} · {t("holder", { name: ticket.attendeeName ?? buyerName })} · {t("page", { n: i + 1, total })}
          </Text>
        </Page>
      ))}
      {extras.length > 0 && (
        <Page size="A4" style={styles.page}>
          <Text style={[styles.organization, { color: brand }]}>{organization}</Text>
          <Text style={styles.title}>{t("extras")}</Text>
          <Text style={styles.line}>{t("extrasHint")}</Text>
          <View style={styles.extras}>
            {extras.map((e) => (
              <View key={e.code} style={styles.extra} wrap={false}>
                <QrCode text={e.qr} width={EXTRA_QR_SIZE} />
                <Text style={styles.extraName}>{resolveText(e.name, locale, fallback)}</Text>
                <Text style={styles.code}>{e.code}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.footer}>
            {t("order", { number })} · {t("holder", { name: buyerName })}
          </Text>
        </Page>
      )}
    </Document>
  );
}

/**
 * The PDF of the valid tickets (and extras) of the order with this secret, or null when there are none (not paid yet, unknown).
 * `download`: a buyer is waiting for it (refused with `pdf_busy` when too many are); else a mail, which waits its turn.
 */
export async function renderTicketPdf(
  token: string,
  options: { download?: boolean } = {},
): Promise<{ number: string; filename: string; pdf: Buffer } | null> {
  const order = await findOrder(token);
  if (!order) return null;
  const tickets = order.tickets.filter((t) => t.valid);
  const extras = order.extras.flatMap((e) => e.items.filter((i) => i.valid));
  if (order.status !== "confirmed" || tickets.length + extras.length === 0) return null;
  const org = await getOrganization();
  const props = {
    organization: displayName(org, order.locale),
    brand: brandPalette(org?.brandColor ?? DEFAULT_BRAND_COLOR).brand,
    number: order.number,
    buyerName: order.buyerName,
    locale: order.locale,
    fallback: org?.defaultLocale ?? order.locale,
    timeZone: org?.timezone ?? "Europe/Brussels",
    // Only what the page shows: a scan or handing out an extra does not change it.
    tickets: tickets.map((t) => ({ ...t, visits: t.visits && { ...t.visits, used: 0 } })),
    extras: extras.map((e) => ({ ...e, handedOutAt: null })),
  };
  // Keyed by everything it shows: a cancelled ticket or a new name draws a new one.
  const pdf = await renderPdf(<TicketsDocument {...props} />, { key: pdfKey("tickets", props), download: options.download });
  return { number: order.number, filename: `tickets-${order.number}.pdf`, pdf };
}
