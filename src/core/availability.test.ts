import { describe, expect, it } from "vitest";
import { availabilityOf, canOrder, performanceSale } from "./availability";

describe("availabilityOf", () => {
  it("is available while enough is left", () => {
    expect(availabilityOf({ total: 100, free: 40, held: 0 })).toBe("available");
    expect(availabilityOf({ total: 100, free: 10, held: 0 })).toBe("available");
  });
  it("is almost sold out under 10% left", () => {
    expect(availabilityOf({ total: 100, free: 9, held: 3 })).toBe("few_left");
    expect(availabilityOf({ total: 100, free: 1, held: 0 })).toBe("few_left");
  });
  it("says everything is in baskets, instead of sold out, when only held places remain", () => {
    expect(availabilityOf({ total: 100, free: 0, held: 2 })).toBe("all_held");
  });
  it("is sold out when nothing is free or held", () => {
    expect(availabilityOf({ total: 100, free: 0, held: 0 })).toBe("sold_out");
    expect(availabilityOf({ total: 0, free: 0, held: 0 })).toBe("sold_out");
  });
  it("is always available when the places are unlimited", () => {
    expect(availabilityOf({ total: Infinity, free: Infinity, held: 0 })).toBe("available");
  });
  it("lets buyers order only while something is free", () => {
    expect(canOrder("available")).toBe(true);
    expect(canOrder("few_left")).toBe(true);
    expect(canOrder("all_held")).toBe(false);
    expect(canOrder("sold_out")).toBe(false);
  });
});

describe("performanceSale", () => {
  const now = new Date("2027-03-01T12:00:00Z");
  const soon = new Date("2027-03-14T19:00:00Z");
  const none = { salesStartAt: null, salesEndAt: null };
  const published = { status: "published" as const, ...none };
  const run = (p: Partial<Parameters<typeof performanceSale>[0]> = {}, e: Partial<Parameters<typeof performanceSale>[1]> = {}) =>
    performanceSale({ status: "scheduled", startsAt: soon, ...none, ...p }, { ...published, ...e }, now);

  it("is open for a published event with a performance to come", () => expect(run()).toBe("open"));
  it("is cancelled, whatever else", () => expect(run({ status: "cancelled" }, { status: "closed" })).toBe("cancelled"));
  it("has ended once it started", () => expect(run({ startsAt: new Date("2027-03-01T11:00:00Z") })).toBe("ended"));
  it("stays open after the start while a ticket type is sold", () => {
    const startsAt = new Date("2027-03-01T11:00:00Z");
    expect(run({ startsAt, salesUntil: new Date("2027-03-01T13:00:00Z") })).toBe("open");
    expect(run({ startsAt, salesUntil: now })).toBe("ended");
  });
  it("is closed when the event is closed", () => expect(run({}, { status: "closed" })).toBe("closed"));
  it("waits for the start of the sales and stops at their end", () => {
    expect(run({}, { salesStartAt: new Date("2027-03-02T00:00:00Z") })).toBe("not_started");
    expect(run({}, { salesEndAt: new Date("2027-03-01T00:00:00Z") })).toBe("closed");
  });
  it("lets the performance's own window win over the event's", () => {
    expect(run({ salesStartAt: new Date("2027-02-01T00:00:00Z") }, { salesStartAt: new Date("2027-03-02T00:00:00Z") })).toBe("open");
  });
});
