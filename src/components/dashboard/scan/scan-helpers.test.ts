import { describe, expect, it } from "vitest";
import { defaultPerformanceId, groupPerformancesByEvent, isRepeatScan, performanceValue, resultToColor } from "./scan-client";
import type { ScanPerformance } from "@/modules/orders";
import { initialScanState, scanReducer, splitByToday, type ApiScanResult, type ScanState } from "./scan-core";

// Helper to create a ScanPerformance
const performance = (over: Partial<ScanPerformance> = {}): ScanPerformance => ({
  id: "11111111-1111-1111-1111-111111111111",
  eventId: "22222222-2222-2222-2222-222222222222",
  eventTitle: { nl: "Event 1", en: "Event 1" },
  eventSlug: "event-1",
  slug: "2026-03-14-2000",
  startsAt: new Date("2026-03-14T20:00:00Z"),
  venueName: "Venue A",
  counts: { valid: 100, checkedIn: 0 },
  ...over,
});

describe("defaultPerformanceId", () => {
  const NOW = new Date("2026-03-14T19:30:00Z");

  it("returns null for an empty list", () => {
    expect(defaultPerformanceId([], NOW)).toBeNull();
  });

  it("returns the currently running performance", () => {
    const running = performance({
      id: "running",
      startsAt: new Date("2026-03-14T19:00:00Z"), // Started 30 minutes ago
    });
    const upcoming = performance({
      id: "upcoming",
      startsAt: new Date("2026-03-14T21:00:00Z"),
    });

    expect(defaultPerformanceId([running, upcoming], NOW)).toBe("running");
  });

  it("returns the most recently started performance among multiple running ones", () => {
    const early = performance({
      id: "early",
      startsAt: new Date("2026-03-14T18:00:00Z"), // Started 1.5 hours ago
    });
    const recent = performance({
      id: "recent",
      startsAt: new Date("2026-03-14T19:15:00Z"), // Started 15 minutes ago
    });
    const oldest = performance({
      id: "oldest",
      startsAt: new Date("2026-03-14T17:00:00Z"), // Started 2.5 hours ago
    });

    expect(defaultPerformanceId([early, recent, oldest], NOW)).toBe("recent");
  });

  it("returns the next upcoming performance when none is currently running", () => {
    const past = performance({
      id: "past",
      startsAt: new Date("2026-03-14T10:00:00Z"), // Started 9.5 hours ago, outside 6h window
    });
    const upcoming = performance({
      id: "upcoming",
      startsAt: new Date("2026-03-14T21:00:00Z"), // Starts in 1.5 hours
    });
    const later = performance({
      id: "later",
      startsAt: new Date("2026-03-14T22:00:00Z"), // Starts in 2.5 hours
    });

    expect(defaultPerformanceId([past, upcoming, later], NOW)).toBe("upcoming");
  });

  it("returns the soonest upcoming performance", () => {
    const first = performance({
      id: "first",
      startsAt: new Date("2026-03-15T10:00:00Z"), // Next day morning
    });
    const second = performance({
      id: "second",
      startsAt: new Date("2026-03-15T09:00:00Z"), // Next day morning, earlier
    });

    expect(defaultPerformanceId([first, second], NOW)).toBe("second");
  });

  it("returns the most recent past performance when all are in the past", () => {
    const oldest = performance({
      id: "oldest",
      startsAt: new Date("2026-03-14T17:00:00Z"), // Started 2.5 hours ago
    });
    const recent = performance({
      id: "recent",
      startsAt: new Date("2026-03-14T18:30:00Z"), // Started 1 hour ago
    });

    expect(defaultPerformanceId([oldest, recent], NOW)).toBe("recent");
  });

  it("handles performance at exactly the 6 hour boundary", () => {
    const atBoundary = performance({
      id: "boundary",
      startsAt: new Date("2026-03-14T13:30:00Z"), // Exactly 6 hours before NOW
    });

    // At exactly 6 hours, the performance is still considered (gte in the query)
    expect(defaultPerformanceId([atBoundary], NOW)).toBe("boundary");
  });

  it("handles single performance", () => {
    const single = performance({ id: "single" });
    expect(defaultPerformanceId([single], NOW)).toBe("single");
  });
});

describe("groupPerformancesByEvent", () => {
  it("groups by event, keeping the order of the list", () => {
    const a1 = performance({ id: "a1", eventId: "event-a" });
    const b1 = performance({ id: "b1", eventId: "event-b", eventTitle: { nl: "Event B" } });
    const a2 = performance({ id: "a2", eventId: "event-a", startsAt: new Date("2026-03-15T20:00:00Z") });

    const groups = groupPerformancesByEvent([a1, b1, a2]);

    expect(groups.map((g) => g.eventId)).toEqual(["event-a", "event-b"]);
    expect(groups[0]?.performances.map((p) => p.id)).toEqual(["a1", "a2"]);
    expect(groups[1]?.performances.map((p) => p.id)).toEqual(["b1"]);
    expect(groups[1]?.eventTitle).toEqual({ nl: "Event B" });
  });

  it("is empty for an empty list", () => {
    expect(groupPerformancesByEvent([])).toEqual([]);
  });

  it("carries the event slug along", () => {
    const groups = groupPerformancesByEvent([performance({ eventSlug: "peter-pan" })]);
    expect(groups[0]?.eventSlug).toBe("peter-pan");
  });
});

describe("performanceValue", () => {
  it("is the readable slugs, not the uuid", () => {
    expect(performanceValue(performance({ eventSlug: "peter-pan", slug: "2026-03-14-2000" }))).toBe("peter-pan/2026-03-14-2000");
  });
});

describe("isRepeatScan", () => {
  const LAST = { qr: "v1.abc.sig", performanceId: "perf-1" };

  it("is a repeat when the same QR is scanned for the same performance", () => {
    expect(isRepeatScan(LAST, "v1.abc.sig", "perf-1")).toBe(true);
  });

  it("is not a repeat for another QR, another performance, or no last scan", () => {
    expect(isRepeatScan(LAST, "v1.other.sig", "perf-1")).toBe(false);
    expect(isRepeatScan(LAST, "v1.abc.sig", "perf-2")).toBe(false);
    expect(isRepeatScan(null, "v1.abc.sig", "perf-1")).toBe(false);
  });

  it("lets the same QR count again once a scan without answer may be retried", () => {
    const failed = { ...LAST, retryAt: 2000 };
    expect(isRepeatScan(failed, "v1.abc.sig", "perf-1", 1999)).toBe(true);
    expect(isRepeatScan(failed, "v1.abc.sig", "perf-1", 2000)).toBe(false);
  });
});

describe("resultToColor", () => {
  it("returns green for ok", () => {
    expect(resultToColor("ok")).toBe("green");
  });

  it("returns orange for duplicate", () => {
    expect(resultToColor("duplicate")).toBe("orange");
  });

  it("returns red for wrong_performance", () => {
    expect(resultToColor("wrong_performance")).toBe("red");
  });

  it("returns red for invalid", () => {
    expect(resultToColor("invalid")).toBe("red");
  });

  it("returns red for cancelled", () => {
    expect(resultToColor("cancelled")).toBe("red");
  });

  it("returns red for unknown result", () => {
    expect(resultToColor("unknown")).toBe("red");
  });
});

describe("scanReducer", () => {
  const ticket = {
    ticketId: "t1",
    orderNumber: "2026-000001",
    attendeeName: "Jan Peeters",
    ticketTypeName: { nl: "Volwassene" },
    seat: null,
  };
  const ok = { result: "ok", ticket, counts: { valid: 10, checkedIn: 3 } } as unknown as ApiScanResult;
  const invalid = { result: "invalid" } as ApiScanResult;
  const problem = { type: "about:blank", title: "Network", status: 0, code: "network_error" } as never;
  const hit = { ticketId: "t2", attendeeName: "An", checkedInAt: null } as never;
  const run = (...actions: Parameters<typeof scanReducer>[1][]): ScanState => actions.reduce(scanReducer, initialScanState);

  it("goes from sending to a result, counting the results", () => {
    const state = run({ type: "sent", request: 1 });
    expect(state.phase).toBe("sending");
    const answered = scanReducer(state, { type: "answered", request: 1, outcome: ok });
    expect(answered).toMatchObject({ phase: "result", sequence: 1, result: { counts: { valid: 10, checkedIn: 3 }, sequence: 1 } });
    expect(run({ type: "sent", request: 1 }, { type: "answered", request: 1, outcome: invalid }).result!.counts).toEqual({
      valid: 0,
      checkedIn: 0,
    });
  });

  it("ignores the answer to an older scan", () => {
    const state = run({ type: "sent", request: 1 }, { type: "sent", request: 2 }, { type: "answered", request: 1, outcome: ok });
    expect(state).toMatchObject({ phase: "sending", result: null, sequence: 0 });
    expect(scanReducer(state, { type: "failed", request: 1, problem })).toBe(state);
  });

  it("drops the previous card on a failure, so it does not pass for this ticket", () => {
    const state = run(
      { type: "sent", request: 1 },
      { type: "answered", request: 1, outcome: ok },
      { type: "sent", request: 2 },
      { type: "failed", request: 2, problem },
    );
    expect(state).toMatchObject({ phase: "error", result: null, error: problem, related: [] });
    // The next answer clears the error.
    expect(scanReducer({ ...state, request: 3 }, { type: "answered", request: 3, outcome: ok }).error).toBeNull();
  });

  it("takes the group of the current scan only, and forgets it with the card", () => {
    const shown = run({ type: "sent", request: 1 }, { type: "answered", request: 1, outcome: ok });
    expect(scanReducer(shown, { type: "related", request: 1, hits: [hit] }).related).toEqual([hit]);
    const next = scanReducer(shown, { type: "sent", request: 2 });
    expect(scanReducer(next, { type: "related", request: 1, hits: [hit] }).related).toEqual([]);
    const closed = scanReducer(scanReducer(shown, { type: "related", request: 1, hits: [hit] }), { type: "dismissed" });
    expect(closed).toMatchObject({ phase: "idle", result: null, related: [] });
    // The counter stays at the last answer's, also after an invalid scan.
    expect(scanReducer(closed, { type: "sent", request: 2 })).toMatchObject({ counts: { valid: 10, checkedIn: 3 } });
    expect(
      run(
        { type: "sent", request: 1 },
        { type: "answered", request: 1, outcome: ok },
        { type: "sent", request: 2 },
        { type: "answered", request: 2, outcome: invalid },
      ).counts,
    ).toEqual({ valid: 10, checkedIn: 3 });
  });

  it("keeps waiting for a scan on its way when a card is closed", () => {
    const state = run(
      { type: "sent", request: 1 },
      { type: "answered", request: 1, outcome: ok },
      { type: "sent", request: 2 },
      { type: "dismissed" },
    );
    expect(state.phase).toBe("sending");
  });
});

describe("scanReducer: switching performance", () => {
  const ok = {
    result: "ok",
    ticket: { ticketId: "t1", orderNumber: "1" },
    counts: { valid: 10, checkedIn: 3 },
  } as unknown as ApiScanResult;

  it("clears the screen and drops an answer still on its way for the old performance", () => {
    const shown = [
      { type: "sent", request: 1 },
      { type: "answered", request: 1, outcome: ok },
      { type: "sent", request: 2 },
    ].reduce((s, a) => scanReducer(s, a as Parameters<typeof scanReducer>[1]), initialScanState);
    const switched = scanReducer(shown, { type: "switched" });
    expect(switched).toMatchObject({ phase: "idle", result: null, counts: null, error: null, related: [], sequence: 1 });
    expect(scanReducer(switched, { type: "answered", request: 2, outcome: ok })).toBe(switched);
  });
});

describe("splitByToday", () => {
  const at = (iso: string) => performance({ id: iso, startsAt: new Date(iso) });
  it("puts what starts today (or already started) first, the rest after, in order", () => {
    const now = new Date(2027, 2, 14, 18, 0);
    const list = [
      at(new Date(2027, 2, 13, 22, 0).toISOString()),
      at(new Date(2027, 2, 14, 20, 0).toISOString()),
      at(new Date(2027, 2, 15, 15, 0).toISOString()),
    ];
    const { today, later } = splitByToday(list, now);
    expect(today.map((p) => p.id)).toEqual([list[0]!.id, list[1]!.id]);
    expect(later.map((p) => p.id)).toEqual([list[2]!.id]);
  });
});

// The scan mode is white text on the status colour (COLOR_CLASSES, verdict.ts): readable at a glance, also in
// a dark hall. Every colour keeps at least 4.5:1 (WCAG AA for normal text; the details are not large text).
describe("the status colours of the scan result", () => {
  it("keep white text readable (4.5:1 or more)", async () => {
    const { readFileSync } = await import("node:fs");
    const { contrastRatio } = await import("@/core/organization");
    const css = readFileSync(new URL("../../../app/globals.css", import.meta.url), "utf8");
    for (const token of ["success", "warning", "danger"]) {
      const colors = [...css.matchAll(new RegExp(`--${token}:\\s*(#[0-9a-f]{6})`, "gi"))].map((m) => m[1]!);
      expect(colors.length, token).toBeGreaterThan(0);
      for (const color of colors) expect(contrastRatio("#ffffff", color), `${token} ${color}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
