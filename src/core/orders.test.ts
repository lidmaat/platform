import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_TICKETS_PER_ORDER,
  holdDeadline,
  holdExpired,
  MAX_TICKETS_PER_ORDER,
  orderNumber,
  TOKEN_PATTERN,
  ticketLimit,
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
