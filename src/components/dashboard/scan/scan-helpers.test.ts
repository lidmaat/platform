import { describe, expect, it } from "vitest";
import type { ScanPerformance } from "@/modules/orders";
import {
  initialScanState,
  isRepeatScan,
  orderExtras,
  resultToColor,
  scanReducer,
  splitByToday,
  type ApiScanResult,
  type ScanSearchHit,
  type ScanState,
} from "./scan-core";

// Helper to create a ScanPerformance
const performance = (over: Partial<ScanPerformance> = {}): ScanPerformance => ({
  id: "11111111-1111-1111-1111-111111111111",
  eventId: "22222222-2222-2222-2222-222222222222",
  eventTitle: { nl: "Event 1", en: "Event 1" },
  eventSlug: "event-1",
  slug: "2026-03-14-2000",
  startsAt: new Date("2026-03-14T20:00:00Z"),
  venueName: "Venue A",
  slots: null,
  counts: { valid: 100, checkedIn: 0 },
  ...over,
});

describe("isRepeatScan", () => {
  const LAST = { qr: "v1.abc.sig", performanceId: "perf-1", seenAt: 0 };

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

  it("lets the same QR count again after it was away from the camera: it may be a copy, or someone who comes back", () => {
    const seen = { ...LAST, seenAt: 1000 };
    expect(isRepeatScan(seen, "v1.abc.sig", "perf-1", 3999)).toBe(true);
    expect(isRepeatScan(seen, "v1.abc.sig", "perf-1", 4000)).toBe(false);
  });
});

describe("resultToColor", () => {
  it("returns green for ok", () => {
    expect(resultToColor("ok")).toBe("green");
  });

  it("returns green for a ticket that may come back in", () => {
    expect(resultToColor("reentry")).toBe("green");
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

  it("returns red for a scan outside the entry times", () => {
    expect(resultToColor("outside_hours")).toBe("red");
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

  it("counts who else of the order was let in, also after the card is closed, until a newer scan", () => {
    const shown = run({ type: "sent", request: 1 }, { type: "answered", request: 1, outcome: ok });
    const counted = scanReducer(shown, { type: "counted", sequence: 1, counts: { valid: 10, checkedIn: 6 } });
    expect(scanReducer(counted, { type: "dismissed" }).counts).toEqual({ valid: 10, checkedIn: 6 });
    expect(scanReducer(counted, { type: "counted", sequence: 0, counts: { valid: 10, checkedIn: 4 } })).toBe(counted);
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

describe("orderExtras", () => {
  const hit = (over: Partial<ScanSearchHit>): ScanSearchHit => ({
    ticketId: "item-1",
    code: "code-1",
    orderNumber: "2026-000001",
    attendeeName: "An Peeters",
    ticketTypeName: { nl: "Drankje" },
    seat: null,
    status: "valid",
    checkedInAt: null,
    isExtra: true,
    ...over,
  });
  const ticket = { ticketId: "t1", orderNumber: "2026-000001", attendeeName: "An Peeters", ticketTypeName: { nl: "T" }, seat: null };
  const ticketScan = (result: string) => ({ result, ticket: { ...ticket, passScan: null, visits: null } }) as unknown as ApiScanResult;
  const extra = { itemId: "item-1", orderNumber: "2026-000001", buyerName: "An Peeters", name: { nl: "Drankje" } };

  it("gives the extras of the scanned ticket's order only, each with what was handed out from this screen", () => {
    const hits = [
      hit({}),
      hit({ ticketId: "item-2", checkedInAt: "2026-03-14T19:00:00Z" }),
      hit({ ticketId: "item-3", status: "cancelled" }),
      hit({ ticketId: "item-4" }),
      hit({ ticketId: "other", orderNumber: "12026-000001" }),
      hit({ ticketId: "t2", isExtra: false }),
    ];
    const extras = orderExtras(ticketScan("ok"), hits, { "item-4": "2026-03-14T19:45:00Z" });
    expect(extras.map((e) => [e.itemId, e.handedOutAt, e.canHandOut])).toEqual([
      ["item-1", null, true],
      ["item-2", "2026-03-14T19:00:00Z", false],
      ["item-3", null, false],
      ["item-4", "2026-03-14T19:45:00Z", false],
    ]);
  });

  it("after the code of an extra: the whole order's extras, that one marked", () => {
    const outcome = { result: "extra_ok", extra, handedOutAt: "2026-03-14T19:45:00Z" } as ApiScanResult;
    const hits = [hit({ checkedInAt: "2026-03-14T19:45:00Z" }), hit({ ticketId: "item-2" })];
    expect(orderExtras(outcome, hits, {}).map((e) => [e.itemId, e.current, e.canHandOut])).toEqual([
      ["item-1", true, false],
      ["item-2", false, true],
    ]);
  });

  it("shows them but hands none out when the scanned ticket may not go in, and has none for an unknown code", () => {
    expect(orderExtras(ticketScan("cancelled"), [hit({})], {}).map((e) => e.canHandOut)).toEqual([false]);
    expect(orderExtras({ result: "invalid" }, [hit({})], {})).toEqual([]);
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
