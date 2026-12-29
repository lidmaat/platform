import { describe, expect, it } from "vitest";
import { keptCents, REFUND_ATTENTION_AFTER_MS, refundableCents, refundableTotal, refundNeedsAttention, ticketShares } from "./payments";

describe("keptCents", () => {
  const line = (quantity: number, totalCents: number, cancelled: number[] = [], persons = 1) => ({
    quantity,
    totalCents,
    persons,
    cancelled,
  });
  const seat = line(1, 1250);

  it("is the value of a confirmed order less its cancelled tickets", () => {
    expect(keptCents(true, [seat, seat])).toBe(2500);
    expect(keptCents(true, [seat, line(1, 1250, [0])])).toBe(1250);
    // Three places on one line, one of them cancelled.
    expect(keptCents(true, [line(3, 3000, [1])])).toBe(2000);
  });

  it("keeps a fee, and nothing of an order that is not confirmed", () => {
    expect(keptCents(true, [seat, line(1, 100)])).toBe(1350);
    expect(keptCents(false, [seat, seat])).toBe(0);
  });

  it("counts the cent more that one ticket of a line cost with that ticket", () => {
    // €32.50 over three tickets: 1084 + 1083 + 1083.
    expect(keptCents(true, [line(3, 3250, [0])])).toBe(2166);
    expect(keptCents(true, [line(3, 3250, [2])])).toBe(2167);
    expect(keptCents(true, [line(3, 3250, [0, 1, 2])])).toBe(0);
    // Two family tickets for two: 501 + 500, and 501 over its people is 251 + 250.
    expect(ticketShares(1001, 4, 2)).toEqual([251, 250, 250, 250]);
    expect(keptCents(true, [line(4, 1001, [0, 1], 2)])).toBe(500);
  });
});

describe("refundableCents", () => {
  const paid = { status: "paid" as const, amountCents: 2500, refundedCents: 0 };
  const nothingKept = { keptCents: 0, paidCents: 2500, refundedCents: 0 };

  it("gives everything back when the order keeps nothing, less what went back already", () => {
    expect(refundableCents(paid, nothingKept)).toBe(2500);
    expect(refundableCents({ ...paid, refundedCents: 1000 }, { ...nothingKept, refundedCents: 1000 })).toBe(1500);
    expect(refundableCents({ ...paid, refundedCents: 2500 }, { ...nothingKept, refundedCents: 2500 })).toBe(0);
  });

  it("lets the order keep what it is still worth", () => {
    expect(refundableCents(paid, { ...nothingKept, keptCents: 2500 })).toBe(0);
    // One of two tickets cancelled.
    expect(refundableCents(paid, { ...nothingKept, keptCents: 1250 })).toBe(1250);
    // Paid twice: one of the two can go back, but not more than that.
    const twice = { keptCents: 2500, paidCents: 5000, refundedCents: 0 };
    expect(refundableCents(paid, twice)).toBe(2500);
    expect(refundableCents({ ...paid, refundedCents: 500 }, { ...twice, refundedCents: 500 })).toBe(2000);
  });

  it("counts what the order can spare once, over all its payments", () => {
    // Paid twice, one of two tickets cancelled: each payment could go back whole, together no more than 3750.
    const twice = { keptCents: 1250, paidCents: 5000, refundedCents: 0 };
    expect(refundableTotal([2500, 2500], twice)).toBe(3750);
    expect(refundableTotal([2500, 2500], { ...twice, keptCents: 0 })).toBe(5000);
    expect(refundableTotal([], { keptCents: 0, paidCents: 0, refundedCents: 0 })).toBe(0);
  });

  it("gives nothing back of a payment that was not paid", () => {
    for (const status of ["open", "pending", "failed", "expired", "cancelled"] as const) {
      expect(refundableCents({ ...paid, status }, nothingKept)).toBe(0);
    }
  });
});

describe("refundNeedsAttention", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const stuck = { status: "pending", mode: "api", createdAt: ago(REFUND_ATTENTION_AFTER_MS + 1), checkedAt: null } as const;

  it("flags a pending refund through the provider the provider never answered about for too long", () => {
    expect(refundNeedsAttention(stuck, now)).toBe(true);
    expect(refundNeedsAttention({ ...stuck, createdAt: ago(60_000) }, now)).toBe(false);
  });

  it("counts from the provider's last answer: a refund it is still paying back is not stuck", () => {
    expect(refundNeedsAttention({ ...stuck, checkedAt: ago(60_000) }, now)).toBe(false);
    expect(refundNeedsAttention({ ...stuck, checkedAt: ago(REFUND_ATTENTION_AFTER_MS + 1) }, now)).toBe(true);
  });

  it("never flags a settled or a recorded refund", () => {
    expect(refundNeedsAttention({ ...stuck, status: "done" }, now)).toBe(false);
    expect(refundNeedsAttention({ ...stuck, status: "failed" }, now)).toBe(false);
    expect(refundNeedsAttention({ ...stuck, mode: "manual" }, now)).toBe(false);
  });
});
