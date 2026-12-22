import { describe, expect, it } from "vitest";
import { type SeatStatus } from "./events";
import {
  applyChanges,
  createSnapshotBuffer,
  mergeLiveMessages,
  parseCheckInMessage,
  parseLiveSeatsMessage,
  splitSeatChanges,
  type SeatStateSnapshot,
} from "./live-seats";

describe("applyChanges", () => {
  it("adds seats that are taken and drops seats that are free again", () => {
    const before = { A1: "held", A2: "sold" } as const;
    expect(applyChanges(before, { A1: "available", A3: "held" })).toEqual({ A2: "sold", A3: "held" });
    // The input is not changed.
    expect(before).toEqual({ A1: "held", A2: "sold" });
  });
  it("turns a held seat into a sold one", () => {
    expect(applyChanges({ A1: "held" }, { A1: "sold" })).toEqual({ A1: "sold" });
  });
});

describe("parseLiveSeatsMessage", () => {
  it("reads a message and refuses anything else", () => {
    expect(parseLiveSeatsMessage('{"changes":{"A1":"held"},"availability":"available"}')).toEqual({
      changes: { A1: "held" },
      availability: "available",
    });
    expect(parseLiveSeatsMessage("nope")).toBeNull();
    expect(parseLiveSeatsMessage('{"changes":{}}')).toBeNull();
    expect(parseLiveSeatsMessage("null")).toBeNull();
  });
});

describe("parseCheckInMessage", () => {
  // The check-in message goes to a room buyers follow too (design doc 12 M5.4): ids and a time only.
  const checkIn = JSON.stringify({ seatId: "seat-1", ticketId: "ticket-1", checkedInAt: "2026-03-14T19:45:00.000Z" });

  it("reads a scan's message and refuses anything else", () => {
    expect(parseCheckInMessage(checkIn)).toEqual({ seatId: "seat-1", ticketId: "ticket-1", checkedInAt: "2026-03-14T19:45:00.000Z" });
    // A ticket without a seat (free places) has seatId null.
    expect(parseCheckInMessage(JSON.stringify({ seatId: null, ticketId: "t", checkedInAt: "x" }))).toMatchObject({ seatId: null });
    expect(parseCheckInMessage("nope")).toBeNull();
    expect(parseCheckInMessage('{"ticketId":"t"}')).toBeNull();
    expect(parseCheckInMessage('{"seatId":5,"ticketId":"t","checkedInAt":"x"}')).toBeNull();
    // A seat message is not a check-in, and a check-in is not a seat message: buyer clients ignore it.
    expect(parseCheckInMessage('{"changes":{},"availability":"available"}')).toBeNull();
    expect(parseLiveSeatsMessage(checkIn)).toBeNull();
  });
});

describe("mergeLiveMessages", () => {
  const seats = (changes: Record<string, string>, availability = "available") => JSON.stringify({ changes, availability });

  it("makes one message of seat messages, each seat's last status and the last availability", () => {
    const merged = mergeLiveMessages([seats({ a1: "held", a2: "held" }), seats({ a2: "available", a3: "sold" }, "few_left")]);
    expect(merged.map((m) => JSON.parse(m) as unknown)).toEqual([
      { changes: { a1: "held", a2: "available", a3: "sold" }, availability: "few_left" },
    ]);
  });

  it("keeps other messages as they are, in order", () => {
    const other = JSON.stringify({ status: "confirmed" });
    expect(mergeLiveMessages([other, seats({ a1: "held" }), seats({ a2: "held" }), other])).toEqual([
      other,
      seats({ a1: "held", a2: "held" }),
      other,
    ]);
    expect(mergeLiveMessages([])).toEqual([]);
  });

  it("keeps a scan's check-in message as it is, next to seat messages", () => {
    const checkIn = JSON.stringify({ seatId: "seat-1", ticketId: "ticket-1", checkedInAt: "2026-03-14T19:45:00.000Z" });
    expect(mergeLiveMessages([seats({ a1: "held" }), checkIn])).toEqual([seats({ a1: "held" }), checkIn]);
  });
});

describe("createSnapshotBuffer", () => {
  it("lets messages through while nothing loads", () => {
    const buffer = createSnapshotBuffer<string>();
    expect(buffer.hear("a")).toBe(true);
  });

  it("keeps the messages heard during a load, to apply after its snapshot in order", () => {
    const buffer = createSnapshotBuffer<string>();
    const load = buffer.begin();
    expect(buffer.hear("taken")).toBe(false);
    expect(buffer.hear("released")).toBe(false);
    expect(buffer.finish(load)).toEqual(["taken", "released"]);
    expect(buffer.hear("after")).toBe(true);
  });

  it("drops the answer of an older load that comes after a newer one started, keeping every message for the newer", () => {
    const buffer = createSnapshotBuffer<string>();
    const first = buffer.begin();
    buffer.hear("a");
    const second = buffer.begin();
    buffer.hear("b");
    expect(buffer.finish(first)).toBeNull();
    expect(buffer.hear("c")).toBe(false);
    expect(buffer.finish(second)).toEqual(["a", "b", "c"]);
  });

  it("gives back the messages also when the load failed, and starts empty the next time", () => {
    const buffer = createSnapshotBuffer<string>();
    const load = buffer.begin();
    buffer.hear("a");
    expect(buffer.finish(load)).toEqual(["a"]);
    expect(buffer.finish(buffer.begin())).toEqual([]);
  });
});

describe("a seat map following a snapshot and live messages", () => {
  it("keeps a seat taken while the snapshot loaded, though the snapshot was read before", () => {
    const buffer = createSnapshotBuffer<{ changes: Record<string, SeatStatus> }>();
    let seats: SeatStateSnapshot["unavailable"] = {};
    const load = buffer.begin();
    // Someone takes A1 after the server read the snapshot, before the snapshot arrives here.
    const live = { changes: { A1: "held" as const } };
    if (buffer.hear(live)) seats = applyChanges(seats, live.changes);
    seats = {}; // the snapshot, without A1
    for (const message of buffer.finish(load)!) seats = applyChanges(seats, message.changes);
    expect(seats).toEqual({ A1: "held" });
  });
});

// Seat changes go out through Postgres NOTIFY, which refuses more than 8000 bytes and then aborts the
// transaction that made the change: split by size, whatever the seat keys look like.
describe("splitSeatChanges", () => {
  const standing = { availability: "few_left", freePlaces: null } as const;
  const size = (message: object) => new TextEncoder().encode(JSON.stringify(message)).length;

  it("keeps every message under the limit, with every seat once and the standing on each", () => {
    // Long keys from the editor, and a name with non-ASCII letters (two bytes each).
    const changes = Object.fromEntries(
      Array.from(
        { length: 400 },
        (_, i) => [`zaal-één/balkon-links/rij-${Math.floor(i / 20)}/stoel-${i}`, i % 2 ? "held" : "sold"] as const,
      ),
    );
    const messages = splitSeatChanges(changes, standing, 2000);
    expect(messages.length).toBeGreaterThan(1);
    for (const message of messages) {
      expect(size(message)).toBeLessThanOrEqual(2000);
      expect(message).toMatchObject(standing);
    }
    expect(Object.assign({}, ...messages.map((m) => m.changes))).toEqual(changes);
  });

  it("fills a message right up to the limit", () => {
    const changes = { a: "held", b: "held", c: "held" } as const;
    const exact = size({ changes: { a: "held", b: "held" }, ...standing });
    expect(splitSeatChanges(changes, standing, exact).map((m) => Object.keys(m.changes))).toEqual([["a", "b"], ["c"]]);
    expect(splitSeatChanges(changes, standing, exact - 1).map((m) => Object.keys(m.changes))).toEqual([["a"], ["b"], ["c"]]);
  });

  it("sends nothing without changes, and refuses a seat that cannot fit at all", () => {
    expect(splitSeatChanges({}, standing, 100)).toEqual([]);
    expect(() => splitSeatChanges({ ["x".repeat(200)]: "held" }, standing, 100)).toThrow(/does not fit/);
  });
});
