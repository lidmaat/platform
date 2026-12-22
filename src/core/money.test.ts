import { describe, expect, it } from "vitest";
import { centsToInput, parseEuros } from "./money";

describe("parseEuros", () => {
  it("reads the ways people type an amount", () => {
    const cases: [string, number][] = [
      ["12,50", 1250],
      ["12.50", 1250],
      ["12,5", 1250],
      ["12", 1200],
      ["€ 12", 1200],
      ["0", 0],
      ["0,99", 99],
      ["1.250,00", 125000],
      ["1,250.00", 125000],
      ["1.250.000", 125000000],
      ["1.250", 125000],
    ];
    for (const [input, cents] of cases) expect(parseEuros(input), input).toBe(cents);
  });

  it("refuses what is not an amount", () => {
    for (const input of ["", "abc", "12,505", "-5", "12,50,1", "1e3", "1.25.0", "12."]) expect(parseEuros(input), input).toBeNull();
  });
});

describe("centsToInput", () => {
  it("writes cents the Belgian way", () => {
    expect(centsToInput(1250)).toBe("12,50");
    expect(centsToInput(5)).toBe("0,05");
  });
});
