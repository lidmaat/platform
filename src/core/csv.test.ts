import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "./csv";

describe("csvCell", () => {
  it("leaves plain text and numbers alone", () => {
    expect(csvCell("Janssens")).toBe("Janssens");
    expect(csvCell(12.5)).toBe("12.5");
    expect(csvCell(-3)).toBe("-3");
    expect(csvCell(null)).toBe("");
  });

  it("quotes separators, quotes and line breaks", () => {
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("quotes commas and tabs, so a spreadsheet that splits on them keeps one cell (no formula after the comma)", () => {
    expect(csvCell("Jan,=1+1")).toBe('"Jan,=1+1"');
    expect(csvCell("a\tb")).toBe('"a\tb"');
  });

  it("keeps text from being read as a formula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+32 470")).toBe("'+32 470");
    expect(csvCell("@me")).toBe("'@me");
  });
});

describe("toCsv", () => {
  it("writes a byte order mark, semicolons and CRLF", () => {
    expect(toCsv(["A", "B"], [["x", 1]])).toBe("﻿A;B\r\nx;1\r\n");
  });
});
