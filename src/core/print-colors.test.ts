import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRINT_COLORS } from "./print-colors";

// Mails and PDFs use the same colours as the web pages: this test keeps the two equal.
describe("PRINT_COLORS", () => {
  it("match the tokens in globals.css", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css)?.[1];
    expect(PRINT_COLORS).toEqual({
      ink: token("ink"),
      muted: token("ink-muted"),
      ground: token("ground"),
      surface: token("surface"),
      line: token("line"),
    });
  });
});
