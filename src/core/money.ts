// Money is stored in whole cents (design doc 03 §0), incl. VAT.

/** Belgian VAT rates; 6 % is the rate for admission to cultural events. */
export const VAT_RATES = [0, 6, 12, 21] as const;
export type VatRate = (typeof VAT_RATES)[number];
export const DEFAULT_VAT_RATE: VatRate = 6;

export const MAX_PRICE_CENTS = 100_000_00;

/** organization.currency; only euro for now (Belgian non-profits). */
export const CURRENCY = "EUR";

/**
 * "12,50", "12.5", "€ 12", "1.250,00" → cents, read the Belgian way: with one kind of
 * separator, a comma is the decimal sign and a dot followed by three digits groups
 * thousands. Null when it is not an amount or has more than two decimals.
 */
export function parseEuros(input: string): number | null {
  let text = input.replace(/[€\s]/g, "");
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    // Both: the last one is the decimal sign, the other one groups.
    const decimal = Math.max(comma, dot);
    text = `${text.slice(0, decimal).replace(/[.,]/g, "")}.${text.slice(decimal + 1)}`;
  } else if (comma >= 0) {
    text = text.replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replaceAll(".", "");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 1250 → "12,50" (for an input field; display uses Intl with the currency). */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** An amount in equal parts, exact to the cent: what does not divide goes on the first ones. */
export function splitCents(totalCents: number, parts: number): number[] {
  const share = Math.floor(totalCents / parts);
  return Array.from({ length: parts }, (_, i) => share + (i < totalCents - share * parts ? 1 : 0));
}
