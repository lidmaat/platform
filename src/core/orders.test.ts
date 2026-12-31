import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_TICKETS_PER_ORDER,
  holdDeadline,
  holdExpired,
  MAX_TICKETS_PER_ORDER,
  orderNumber,
  TOKEN_PATTERN,
  ticketLimit,
  mostTickets,
} from "./orders";

describe("holds", () => {
  const now = new Date("2026-12-09T10:00:00Z");

  it("ends a hold the given minutes from now", () => {
    expect(holdDeadline(now, 10)).toEqual(new Date("2026-12-09T10:10:00Z"));
  });

  it("is over exactly at the deadline, not before", () => {
    expect(holdExpired(new Date("2026-12-09T10:00:00Z"), now)).toBe(true);
    expect(holdExpired(new Date("2026-12-09T10:00:01Z"), now)).toBe(false);
  });

  it("never expires without a deadline", () => {
    expect(holdExpired(null, now)).toBe(false);
  });
});

describe("ticketLimit", () => {
  it("falls back to the default and never goes above the maximum", () => {
    expect(ticketLimit(null)).toBe(DEFAULT_MAX_TICKETS_PER_ORDER);
    expect(ticketLimit(4)).toBe(4);
    expect(ticketLimit(MAX_TICKETS_PER_ORDER + 100)).toBe(MAX_TICKETS_PER_ORDER);
  });
});

describe("orderNumber", () => {
  it("pads the count to six digits after the year", () => {
    expect(orderNumber(2026, 123)).toBe("2026-000123");
    expect(orderNumber(2026, 1234567)).toBe("2026-1234567");
  });
});

describe("TOKEN_PATTERN", () => {
  it("takes 43 url-safe characters and nothing else", () => {
    expect(TOKEN_PATTERN.test("a".repeat(43))).toBe(true);
    expect(TOKEN_PATTERN.test("A_-".repeat(14) + "a")).toBe(true);
    expect(TOKEN_PATTERN.test("a".repeat(42))).toBe(false);
    expect(TOKEN_PATTERN.test("a".repeat(44))).toBe(false);
    expect(TOKEN_PATTERN.test("a".repeat(42) + "/")).toBe(false);
  });
});

describe("mostTickets", () => {
  const type = { persons: 1, maxPerOrder: null, held: 2, inBasket: 3, ticketLimit: 10, freePlaces: null };

  it("stops at the tickets of an order, the most of a type and the places left", () => {
    expect(mostTickets(type)).toBe(9);
    expect(mostTickets({ ...type, maxPerOrder: 4 })).toBe(4);
    expect(mostTickets({ ...type, freePlaces: 1 })).toBe(3);
  });

  it("counts a family ticket as all of its people", () => {
    expect(mostTickets({ ...type, persons: 4, held: 1, inBasket: 4, freePlaces: 7 })).toBe(2);
  });

  it("never asks to give back what is held", () => {
    expect(mostTickets({ ...type, maxPerOrder: 1, freePlaces: -2 })).toBe(2);
  });
});
