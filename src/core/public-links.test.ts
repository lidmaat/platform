import { describe, expect, it } from "vitest";
import { ROUTES } from "./constants";
import { orderHref } from "./public-links";

describe("orderHref", () => {
  it("goes straight to the one date that is open", () => {
    expect(
      orderHref("play", [
        { slug: "2027-01-01", sale: "closed" },
        { slug: "2027-01-02", sale: "open" },
      ]),
    ).toBe(ROUTES.publicPerformance("play", "2027-01-02"));
  });

  it("goes to the calendar with several open dates or none", () => {
    const open = [
      { slug: "a", sale: "open" },
      { slug: "b", sale: "open" },
    ];
    expect(orderHref("play", open)).toBe(ROUTES.publicCalendar("play"));
    expect(orderHref("play", [])).toBe(ROUTES.publicCalendar("play"));
  });
});
