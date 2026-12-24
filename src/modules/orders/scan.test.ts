import { describe, expect, it } from "vitest";
import { decideScan, SCAN_CLOCK_AHEAD_MS, SCAN_MAX_AGE_MS, scanTime } from "./scan";

// The result mapping of a scan, in the order of design doc 12 M5.1: code and ticket first, then status,
// performance, first scan. (The ok/duplicate race inside the locked transaction is covered by the
// integration tests.)

const PERF_A = "11111111-1111-1111-1111-111111111111";
const PERF_B = "22222222-2222-2222-2222-222222222222";

const ticket = (over: Partial<{ status: "valid" | "cancelled"; performanceId: string; firstCheckedInAt: Date | null }> = {}) => ({
  status: "valid" as const,
  performanceId: PERF_A,
  firstCheckedInAt: null,
  ...over,
});

describe("decideScan", () => {
  it("is invalid without a resolvable code or without a ticket for it", () => {
    expect(decideScan({ code: null, ticket: ticket(), performanceId: PERF_A })).toBe("invalid");
    expect(decideScan({ code: "abc", ticket: null, performanceId: PERF_A })).toBe("invalid");
    expect(decideScan({ code: null, ticket: null, performanceId: PERF_A })).toBe("invalid");
  });

  it("is cancelled for a ticket that is not valid, whatever else is wrong with it", () => {
    expect(decideScan({ code: "abc", ticket: ticket({ status: "cancelled" }), performanceId: PERF_A })).toBe("cancelled");
    expect(decideScan({ code: "abc", ticket: ticket({ status: "cancelled", performanceId: PERF_B }), performanceId: PERF_A })).toBe(
      "cancelled",
    );
  });

  it("is wrong_performance for a valid ticket of another performance", () => {
    expect(decideScan({ code: "abc", ticket: ticket({ performanceId: PERF_B }), performanceId: PERF_A })).toBe("wrong_performance");
  });

  it("is cancelled for a valid ticket of this performance when the performance was cancelled", () => {
    expect(decideScan({ code: "abc", ticket: ticket(), performanceId: PERF_A, performanceCancelled: true })).toBe("cancelled");
    const at = new Date("2026-03-14T19:30:00Z");
    expect(decideScan({ code: "abc", ticket: ticket({ firstCheckedInAt: at }), performanceId: PERF_A, performanceCancelled: true })).toBe(
      "cancelled",
    );
  });

  it("is duplicate for a ticket that already went in", () => {
    const at = new Date("2026-03-14T19:30:00Z");
    expect(decideScan({ code: "abc", ticket: ticket({ firstCheckedInAt: at }), performanceId: PERF_A })).toBe("duplicate");
    // A wrong performance is reported before the duplicate.
    expect(decideScan({ code: "abc", ticket: ticket({ performanceId: PERF_B, firstCheckedInAt: at }), performanceId: PERF_A })).toBe(
      "wrong_performance",
    );
  });

  it("is outside_hours when the ticket type does not give entry now, but a ticket already in stays a duplicate", () => {
    expect(decideScan({ code: "abc", ticket: ticket(), performanceId: PERF_A, outsideHours: true })).toBe("outside_hours");
    const inAlready = ticket({ firstCheckedInAt: new Date("2026-03-14T19:30:00Z") });
    expect(decideScan({ code: "abc", ticket: inAlready, performanceId: PERF_A, outsideHours: true })).toBe("duplicate");
  });

  it("is reentry instead of duplicate when the ticket type allows it, within its hours", () => {
    const inAlready = ticket({ firstCheckedInAt: new Date("2026-03-14T19:30:00Z") });
    const args = { code: "abc", ticket: inAlready, performanceId: PERF_A, reentry: true };
    expect(decideScan(args)).toBe("reentry");
    expect(decideScan({ ...args, outsideHours: true })).toBe("outside_hours");
    expect(decideScan({ ...args, ticket: ticket() })).toBe("ok");
  });

  it("is ok for a valid ticket of this performance that has not gone in yet", () => {
    expect(decideScan({ code: "abc", ticket: ticket(), performanceId: PERF_A })).toBe("ok");
  });

  it("refuses a card whose visits are used, but not one that is in already", () => {
    const args = { code: "abc", performanceId: PERF_A, usedUp: true };
    expect(decideScan({ ...args, ticket: ticket() })).toBe("no_visits_left");
    expect(decideScan({ ...args, ticket: ticket({ firstCheckedInAt: new Date() }) })).toBe("duplicate");
    expect(decideScan({ ...args, ticket: ticket({ firstCheckedInAt: new Date() }), reentry: true })).toBe("reentry");
  });
});

describe("scanTime", () => {
  const now = new Date("2027-03-14T19:45:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms);

  it("keeps the device's time when it is believable: a moment ago, or a little ahead of the server", () => {
    expect(scanTime(at(-3_000), now)).toEqual({ at: at(-3_000), trusted: true });
    expect(scanTime(at(SCAN_CLOCK_AHEAD_MS), now)).toEqual({ at: at(SCAN_CLOCK_AHEAD_MS), trusted: true });
    expect(scanTime(at(-SCAN_MAX_AGE_MS), now)).toEqual({ at: at(-SCAN_MAX_AGE_MS), trusted: true });
  });

  it("uses the server's time for a device clock in the future, long ago, or broken", () => {
    expect(scanTime(at(SCAN_CLOCK_AHEAD_MS + 1), now)).toEqual({ at: now, trusted: false });
    expect(scanTime(at(-SCAN_MAX_AGE_MS - 1), now)).toEqual({ at: now, trusted: false });
    expect(scanTime(new Date("1970-01-01T00:00:00.000Z"), now)).toEqual({ at: now, trusted: false });
    expect(scanTime(new Date(Number.NaN), now)).toEqual({ at: now, trusted: false });
  });
});
