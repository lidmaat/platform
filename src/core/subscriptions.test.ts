import { describe, expect, it } from "vitest";
import { isRenewalBlock, renewalBlock, subscriptionSale } from "./subscriptions";

describe("subscriptionSale", () => {
  const at = (day: number) => new Date(Date.UTC(2027, 0, day));
  const date = (day: number, status: "scheduled" | "cancelled" = "scheduled") => ({ startsAt: at(day), status });
  const s = { status: "published" as const, salesStartAt: at(2), salesEndAt: at(8) };
  const dates = [date(10), date(20)];

  it("follows its sales period", () => {
    expect(subscriptionSale(s, dates, at(1))).toBe("not_started");
    expect(subscriptionSale(s, dates, at(2))).toBe("open");
    expect(subscriptionSale(s, dates, at(8))).toBe("closed");
    expect(subscriptionSale({ ...s, status: "closed" }, dates, at(3))).toBe("closed");
  });

  it("ends when the first date that goes on starts", () => {
    const always = { ...s, salesStartAt: null, salesEndAt: null };
    expect(subscriptionSale(always, dates, at(10))).toBe("ended");
    expect(subscriptionSale(always, [date(10, "cancelled"), date(20)], at(10))).toBe("open");
    expect(subscriptionSale(always, [date(10, "cancelled")], at(3))).toBe("ended");
  });
});

it("knows the seats kept for a renewal", () => {
  expect(isRenewalBlock(renewalBlock("x"))).toBe(true);
  expect(isRenewalBlock("techniek")).toBe(false);
  expect(isRenewalBlock(null)).toBe(false);
});
