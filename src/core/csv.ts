// CSV files for spreadsheets (design doc 05 §7). Written for Excel as it is set up in Belgium: a semicolon between
// columns and a byte order mark, so it opens straight away with the accents right. Text that a spreadsheet
// would read as a formula gets a quote in front (CSV injection): names and e-mail addresses come from buyers.

const SEPARATOR = ";";
const BOM = "﻿";
const FORMULA = /^[=+\-@\t\r]/;

export type CsvValue = string | number | null | undefined;

/**
 * One cell: quoted when it holds a separator, a quote or a line break. Also a comma or tab: a spreadsheet set up to split on
 * those would otherwise start a new cell there, past the formula check above.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && FORMULA.test(text)) text = `'${text}`;
  return /[";,\t\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** A whole file: the header and the rows, lines ending in CRLF as the format asks. */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  return BOM + [header, ...rows].map((row) => row.map(csvCell).join(SEPARATOR)).join("\r\n") + "\r\n";
}
