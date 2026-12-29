// Name cards (design doc 05 §7): a card per ticket (or per order) that the welcome desk hands out, often in the style of the
// show. The organization draws one design per event: a background image, a card size, and where the name and the seat
// go. The export of a date prints them on A4, as many as fit. Pure rules here; the PDF is in src/modules/orders.

export const NAME_CARD_FIELDS = ["name", "seat"] as const;
export type NameCardFieldKind = (typeof NAME_CARD_FIELDS)[number];

/** The three fonts every PDF reader has (Helvetica, Times, Courier); a name with other letters gets an embedded stand-in (pdf-fonts.ts). */
export const NAME_CARD_FONTS = ["sans", "serif", "mono"] as const;
export type NameCardFont = (typeof NAME_CARD_FONTS)[number];

export const NAME_CARD_ALIGNS = ["left", "center", "right"] as const;
type NameCardAlign = (typeof NAME_CARD_ALIGNS)[number];

/** How the name is written: "Janssens J.", "Jan Janssens" or "Jan". */
export const NAME_STYLES = ["last_initial", "full", "first"] as const;
export type NameStyle = (typeof NAME_STYLES)[number];

/** A card for every ticket (with its seat), or one for every order (with all its seats). */
export const NAME_CARD_PER = ["ticket", "order"] as const;
type NameCardPer = (typeof NAME_CARD_PER)[number];

export type NameCardField = {
  kind: NameCardFieldKind;
  show: boolean;
  /** Where the text box starts, as fractions of the card (0–1 from the left and from the top). */
  x: number;
  y: number;
  /** How wide the box is, as a fraction of the card; a longer text gets smaller to fit. */
  width: number;
  /** Font size in points. */
  size: number;
  /** `#rrggbb` */
  color: string;
  font: NameCardFont;
  bold: boolean;
  align: NameCardAlign;
};

export type NameCardDesign = {
  widthMm: number;
  heightMm: number;
  per: NameCardPer;
  nameStyle: NameStyle;
  /** Space between the cards on the sheet; 0 puts them edge to edge (one cut between two cards). */
  gapMm: number;
  /** Short lines in the margin where to cut. */
  cutMarks: boolean;
  /** One of each kind, in the order of NAME_CARD_FIELDS. */
  fields: NameCardField[];
};

export const NAME_CARD_LIMITS = {
  minMm: 30,
  /** What fits on A4 within the margins. */
  maxWidthMm: 190,
  maxHeightMm: 277,
  maxGapMm: 20,
  minSize: 4,
  maxSize: 96,
} as const;

/** Usual card sizes (mm, landscape). */
export const NAME_CARD_PRESETS = [
  { key: "business", widthMm: 85, heightMm: 55 },
  { key: "badge", widthMm: 90, heightMm: 60 },
  { key: "a7", widthMm: 105, heightMm: 74 },
  { key: "a6", widthMm: 148, heightMm: 105 },
] as const;

export const COLOR = /^#[0-9a-f]{6}$/;

export function defaultNameCard(): NameCardDesign {
  return {
    widthMm: 85,
    heightMm: 55,
    per: "ticket",
    nameStyle: "last_initial",
    gapMm: 0,
    cutMarks: true,
    fields: [
      { kind: "name", show: true, x: 0.08, y: 0.5, width: 0.84, size: 14, color: "#111111", font: "sans", bold: true, align: "left" },
      { kind: "seat", show: true, x: 0.08, y: 0.7, width: 0.84, size: 12, color: "#111111", font: "sans", bold: false, align: "left" },
    ],
  };
}

export const MM_TO_PT = 72 / 25.4;

/** The sheet the cards are printed on. */
const SHEET = { widthMm: 210, heightMm: 297, marginMm: 10 } as const;

export type SheetLayout = {
  landscape: boolean;
  /** Page size in mm, as printed. */
  pageWidthMm: number;
  pageHeightMm: number;
  columns: number;
  rows: number;
  /** Top left of the first card, so the block of cards sits in the middle of the page. */
  leftMm: number;
  topMm: number;
};

/** How many cards go on a sheet: upright or lying, whichever takes more (upright when equal). */
export function sheetLayout(design: Pick<NameCardDesign, "widthMm" | "heightMm" | "gapMm">): SheetLayout {
  const fit = (room: number, size: number) => Math.max(0, Math.floor((room - 2 * SHEET.marginMm + design.gapMm) / (size + design.gapMm)));
  const options = [false, true].map((landscape) => {
    const pageWidthMm = landscape ? SHEET.heightMm : SHEET.widthMm;
    const pageHeightMm = landscape ? SHEET.widthMm : SHEET.heightMm;
    const columns = fit(pageWidthMm, design.widthMm);
    const rows = fit(pageHeightMm, design.heightMm);
    const blockWidth = columns * design.widthMm + Math.max(0, columns - 1) * design.gapMm;
    const blockHeight = rows * design.heightMm + Math.max(0, rows - 1) * design.gapMm;
    return {
      landscape,
      pageWidthMm,
      pageHeightMm,
      columns,
      rows,
      leftMm: (pageWidthMm - blockWidth) / 2,
      topMm: (pageHeightMm - blockHeight) / 2,
    };
  });
  const [upright, lying] = options as [SheetLayout, SheetLayout];
  return lying.columns * lying.rows > upright.columns * upright.rows ? lying : upright;
}

/** The name as the design wants it. A first name of only spaces leaves just the last name. */
export function nameOnCard(style: NameStyle, first: string, last: string): string {
  const f = first.trim();
  const l = last.trim();
  if (style === "first") return f || l;
  if (style === "full") return `${f} ${l}`.trim();
  const initial = f ? `${[...f][0]!.toUpperCase()}.` : "";
  return `${l} ${initial}`.trim();
}

/** A seat short, as on a ticket stub: row A seat 12 is "A12"; row 3 seat 12 "3-12" (else it reads 312); table 4 seat 2 "4.2". */
export function seatOnCard(seat: { groupKind: string; groupLabel: string; label: string }): string {
  if (seat.groupKind === "table") return `${seat.groupLabel}.${seat.label}`;
  const digits = /\d$/.test(seat.groupLabel) && /^\d/.test(seat.label);
  return `${seat.groupLabel}${digits ? "-" : ""}${seat.label}`;
}

// The average width of a character, as a part of the font size. Courier is exact; the others are a little wide on
// purpose, so a text that is said to fit, fits.
const CHAR_WIDTH: Record<NameCardFont, [regular: number, bold: number]> = {
  sans: [0.56, 0.6],
  serif: [0.5, 0.54],
  mono: [0.6, 0.6],
};

/** The font size that fits `text` in the field's box: its own size, or smaller (never under the minimum). */
export function fittedSize(text: string, field: Pick<NameCardField, "size" | "width" | "font" | "bold">, cardWidthMm: number): number {
  const length = [...text].length;
  if (length === 0) return field.size;
  const room = field.width * cardWidthMm * MM_TO_PT;
  const fits = room / (length * CHAR_WIDTH[field.font][field.bold ? 1 : 0]);
  return Math.max(NAME_CARD_LIMITS.minSize, Math.min(field.size, Math.floor(fits * 10) / 10));
}

// Where the line a text sits on lies below its top, as a part of the font size (about the height of a capital).
const BASELINE = 0.8;

/**
 * Where a text goes on the card, in points: its box, and the font size that fits. A text made smaller keeps the line
 * it sits on (it does not float up in its box), so it still lines up with a line in the background.
 */
export function placeText(text: string, field: NameCardField, design: Pick<NameCardDesign, "widthMm" | "heightMm">) {
  const fontSize = fittedSize(text, field, design.widthMm);
  return {
    fontSize,
    left: field.x * design.widthMm * MM_TO_PT,
    top: field.y * design.heightMm * MM_TO_PT + (field.size - fontSize) * BASELINE,
    width: field.width * design.widthMm * MM_TO_PT,
  };
}
