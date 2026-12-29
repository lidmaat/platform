import { Document, Page, Text } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { pdfFont } from "./pdf-fonts";
import { renderPdf } from "./render-pdf";

describe("pdfFont", () => {
  it("keeps the fonts every reader has for what they can write", () => {
    expect(pdfFont("Helvetica-Bold", "René Müller – € 12,50 “Ça va?”")).toBe("Helvetica-Bold");
    expect(pdfFont("Courier", "")).toBe("Courier");
  });

  it("embeds a font that has the letters of other names", async () => {
    for (const base of ["Helvetica", "Helvetica-Bold", "Times-Roman", "Times-Bold", "Courier", "Courier-Bold"] as const) {
      for (const name of ["Şahin Yıldız", "Łukasz Dvořák", "Ștefan", "Елена", "Γιώργος"]) {
        const font = pdfFont(base, name);
        expect(font).not.toBe(base);
        const pdf = await renderPdf(
          <Document>
            <Page>
              <Text style={{ fontFamily: font }}>{name}</Text>
            </Page>
          </Document>,
        );
        expect(pdf.toString("latin1")).toMatch(/\/BaseFont \/[A-Z]+\+IBMPlex/);
      }
    }
  });
});
