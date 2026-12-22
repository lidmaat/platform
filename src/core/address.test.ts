import { describe, expect, it } from "vitest";
import { formatAddress, routeUrl } from "./address";

const gent = { street: "Kerkstraat 1", postalCode: "9000", city: "Gent", country: "BE" };

describe("formatAddress", () => {
  it("shows a Belgian address on one line, without the country", () => {
    expect(formatAddress(gent)).toBe("Kerkstraat 1, 9000 Gent");
  });

  it("adds the country abroad, and skips empty parts", () => {
    expect(formatAddress({ ...gent, city: "Maastricht", postalCode: "6211", country: "NL" })).toBe("Kerkstraat 1, 6211 Maastricht, NL");
    expect(formatAddress({ ...gent, street: "" })).toBe("9000 Gent");
  });
});

describe("routeUrl", () => {
  it("searches the full address on OpenStreetMap", () => {
    expect(routeUrl(gent)).toBe("https://www.openstreetmap.org/search?query=Kerkstraat%201%2C%209000%20Gent%2C%20BE");
  });
});
