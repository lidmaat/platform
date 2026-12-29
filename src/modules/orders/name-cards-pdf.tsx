import { eq } from "drizzle-orm";
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import { createTranslator } from "use-intl/core";
import { DomainError } from "@/core/errors";
import type { Locale } from "@/core/locale";
import {
  MM_TO_PT,
  nameOnCard,
  type NameCardDesign,
  type NameCardField,
  type NameCardFont,
  placeText,
  seatOnCard,
  sheetLayout,
} from "@/core/name-cards";
import { resolveText } from "@/core/text";
import { db } from "@/db";
import { event, performance } from "@/db/schema";
import en from "@/i18n/messages/en.json";
import nl from "@/i18n/messages/nl.json";
import { imageForPdf } from "@/modules/files";
import { getRegional } from "@/modules/organization";
import { type Guest, listGuests } from "./guests";
import { type PdfFont, pdfFont } from "./pdf-fonts";
import { renderPdf } from "./render-pdf";

// The name cards of one date as a PDF to print on A4 (design doc 05 §7): the event's design, a card per ticket or per
// order, as many on a sheet as fit, with cut marks. In the order of the guest list (by name), so the welcome desk
// finds a card the way it finds a name on the list.

const MESSAGES = { nl, en };

/** Print resolution of the background. */
const DPI = 300;
const CUT_MARK_MM = 5;
const CUT_MARK_GAP_MM = 2;

const FONTS: Record<NameCardFont, [regular: PdfFont, bold: PdfFont]> = {
  sans: ["Helvetica", "Helvetica-Bold"],
  serif: ["Times-Roman", "Times-Bold"],
  mono: ["Courier", "Courier-Bold"],
};

type Card = { name: string; seat: string };

/** What goes on the cards: one per ticket, or one per order with all its seats. */
function cardsOf(guests: Guest[], design: Pick<NameCardDesign, "per" | "nameStyle">): Card[] {
  const name = (g: Guest) => nameOnCard(design.nameStyle, g.firstName, g.lastName);
  const ownName = (g: Guest) => {
    const [first = "", ...rest] = (g.attendeeName ?? "").split(/\s+/);
    return first ? nameOnCard(design.nameStyle, first, rest.join(" ")) : name(g);
  };
  if (design.per === "ticket") return guests.map((g) => ({ name: ownName(g), seat: g.seat ? seatOnCard(g.seat) : "" }));
  const byOrder = new Map<string, { guest: Guest; seats: string[] }>();
  for (const g of guests) {
    const card = byOrder.get(g.orderId) ?? { guest: g, seats: [] };
    if (g.seat) card.seats.push(seatOnCard(g.seat));
    byOrder.set(g.orderId, card);
  }
  return [...byOrder.values()].map(({ guest, seats }) => ({ name: name(guest), seat: seats.join(", ") }));
}

const pt = (mm: number) => mm * MM_TO_PT;

function CardText({ field, text, design }: { field: NameCardField; text: string; design: NameCardDesign }) {
  if (!field.show || !text) return null;
  const { fontSize, left, top, width } = placeText(text, field, design);
  return (
    <Text
      style={{
        position: "absolute",
        left,
        top,
        width,
        fontFamily: pdfFont(FONTS[field.font][field.bold ? 1 : 0], text),
        fontSize,
        lineHeight: 1,
        color: field.color,
        textAlign: field.align,
      }}
    >
      {text}
    </Text>
  );
}

/** Short lines in the margin at every edge of a card, for the cards on this sheet (`count`). */
function CutMarks({ design, layout, count }: { design: NameCardDesign; layout: ReturnType<typeof sheetLayout>; count: number }) {
  const columns = Math.min(layout.columns, count);
  const rows = Math.ceil(count / layout.columns);
  const xs = new Set<number>();
  const ys = new Set<number>();
  for (let c = 0; c < columns; c++) {
    const left = layout.leftMm + c * (design.widthMm + design.gapMm);
    xs.add(left).add(left + design.widthMm);
  }
  for (let r = 0; r < rows; r++) {
    const top = layout.topMm + r * (design.heightMm + design.gapMm);
    ys.add(top).add(top + design.heightMm);
  }
  const bottom = layout.topMm + rows * design.heightMm + (rows - 1) * design.gapMm;
  const right = layout.leftMm + columns * design.widthMm + (columns - 1) * design.gapMm;
  const line = (left: number, top: number, width: number, height: number, key: string) => (
    <View
      key={key}
      style={{ position: "absolute", left: pt(left), top: pt(top), width: pt(width), height: pt(height), backgroundColor: "#000" }}
    />
  );
  const thin = 0.1;
  const length = Math.min(CUT_MARK_MM, layout.topMm - CUT_MARK_GAP_MM, layout.leftMm - CUT_MARK_GAP_MM);
  if (length <= 0) return null;
  return (
    <>
      {[...xs].flatMap((x) => [
        line(x - thin / 2, layout.topMm - CUT_MARK_GAP_MM - length, thin, length, `t${x}`),
        line(x - thin / 2, bottom + CUT_MARK_GAP_MM, thin, length, `b${x}`),
      ])}
      {[...ys].flatMap((y) => [
        line(layout.leftMm - CUT_MARK_GAP_MM - length, y - thin / 2, length, thin, `l${y}`),
        line(right + CUT_MARK_GAP_MM, y - thin / 2, length, thin, `r${y}`),
      ])}
    </>
  );
}

function NameCardsDocument({
  title,
  empty,
  design,
  background,
  cards,
}: {
  title: string;
  empty: string;
  design: NameCardDesign;
  background: Buffer | null;
  cards: Card[];
}) {
  const layout = sheetLayout(design);
  const perPage = layout.columns * layout.rows;
  const pages = Array.from({ length: Math.max(1, Math.ceil(cards.length / perPage)) }, (_, i) =>
    cards.slice(i * perPage, (i + 1) * perPage),
  );
  const [nameField, seatField] = (["name", "seat"] as const).map((kind) => design.fields.find((f) => f.kind === kind));
  return (
    <Document title={title} creator="Lidmaat">
      {pages.map((page, p) => (
        <Page key={p} size="A4" orientation={layout.landscape ? "landscape" : "portrait"} style={{ fontFamily: "Helvetica" }}>
          {page.length === 0 && <Text style={{ margin: 40, fontSize: 12 }}>{empty}</Text>}
          {page.map((card, i) => (
            <View
              key={i}
              wrap={false}
              style={{
                position: "absolute",
                left: pt(layout.leftMm + (i % layout.columns) * (design.widthMm + design.gapMm)),
                top: pt(layout.topMm + Math.floor(i / layout.columns) * (design.heightMm + design.gapMm)),
                width: pt(design.widthMm),
                height: pt(design.heightMm),
                overflow: "hidden",
              }}
            >
              {background && (
                // A PDF image, not an HTML one: react-pdf has no alt text.
                // eslint-disable-next-line jsx-a11y/alt-text
                <Image
                  src={{ data: background, format: "jpg" }}
                  style={{ position: "absolute", left: 0, top: 0, width: pt(design.widthMm), height: pt(design.heightMm) }}
                />
              )}
              {nameField && <CardText field={nameField} text={card.name} design={design} />}
              {seatField && <CardText field={seatField} text={card.seat} design={design} />}
            </View>
          ))}
          {design.cutMarks && page.length > 0 && <CutMarks design={design} layout={layout} count={page.length} />}
        </Page>
      ))}
    </Document>
  );
}

/** The name cards of a date. Throws when the date does not exist or its event has no design. */
export async function renderNameCards(performanceId: string): Promise<{ filename: string; pdf: Buffer }> {
  const [found] = await db()
    .select({ design: event.nameCard, fileId: event.nameCardFileId })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(performance.id, performanceId));
  if (!found) throw new DomainError("performance_not_found");
  if (!found.design) throw new DomainError("name_card_missing");
  const design = found.design;
  const [list, regional, background] = await Promise.all([
    listGuests(performanceId),
    getRegional(),
    found.fileId ? imageForPdf(found.fileId, { width: (design.widthMm / 25.4) * DPI, height: (design.heightMm / 25.4) * DPI }) : null,
  ]);
  if (!list) throw new DomainError("performance_not_found");
  const locale: Locale = regional.defaultLocale;
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "nameCardPdf" });
  const pdf = await renderPdf(
    <NameCardsDocument
      title={t("document", { event: resolveText(list.eventTitle, locale, locale) })}
      empty={t("empty")}
      design={design}
      background={background}
      cards={cardsOf(list.guests, design)}
    />,
    { download: true },
  );
  return { filename: `${list.eventSlug}-${list.performanceSlug}-name-cards.pdf`, pdf };
}
