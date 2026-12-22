import { type Availability } from "./availability";
import { type SeatStatus } from "./events";

// What is sent to buyers who follow a performance's seat map (design doc 02 §2.5): only what changed,
// by seat key, plus how the performance stands now. No names, orders or reasons.

export type LiveSeatsMessage = {
  /** The new status of every seat that changed. */
  changes: Record<string, SeatStatus>;
  availability: Availability;
  /** Free places (no seat) that can still be taken; null at a performance with a seating plan. */
  freePlaces?: number | null;
};

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * The seat changes as messages of at most `maxBytes` each (as JSON), every one with the same standing
 * (availability, free places). Split by size, not by a number of seats: a long seat key from the editor takes more
 * room than "A12", and a message over Postgres' NOTIFY limit aborts the transaction that made the change.
 */
export function splitSeatChanges(
  changes: Readonly<LiveSeatsMessage["changes"]>,
  standing: Omit<LiveSeatsMessage, "changes">,
  maxBytes: number,
): LiveSeatsMessage[] {
  // The message without seats, plus per seat `"key":"status"` and a comma between two.
  const envelope = byteLength(JSON.stringify({ changes: {}, ...standing }));
  const messages: LiveSeatsMessage[] = [];
  let current: LiveSeatsMessage["changes"] = {};
  let bytes = envelope;
  let count = 0;
  for (const [key, status] of Object.entries(changes)) {
    const seat = byteLength(`${JSON.stringify(key)}:${JSON.stringify(status)}`);
    if (envelope + seat > maxBytes) throw new Error(`seat "${key.slice(0, 40)}" alone does not fit in a live message`);
    if (count > 0 && bytes + 1 + seat > maxBytes) {
      messages.push({ changes: current, ...standing });
      current = {};
      bytes = envelope;
      count = 0;
    }
    bytes += (count > 0 ? 1 : 0) + seat;
    current[key] = status;
    count++;
  }
  if (count > 0) messages.push({ changes: current, ...standing });
  return messages;
}

/** The state a buyer needs to draw the map: every seat that is not free, and the overall picture. */
export type SeatStateSnapshot = {
  /** Seats that are not free; a seat that is not listed is. */
  unavailable: Record<string, Exclude<SeatStatus, "available">>;
  availability: Availability;
  freePlaces: number | null;
};

/** The map after `changes`: a seat that became free leaves the list. */
export function applyChanges(
  unavailable: Readonly<SeatStateSnapshot["unavailable"]>,
  changes: Readonly<LiveSeatsMessage["changes"]>,
): SeatStateSnapshot["unavailable"] {
  const next = { ...unavailable };
  for (const [key, status] of Object.entries(changes)) {
    if (status === "available") delete next[key];
    else next[key] = status;
  }
  return next;
}

/** A parsed message, or null when it is not one (the stream is ours, but be strict anyway). */
export function parseLiveSeatsMessage(data: string): LiveSeatsMessage | null {
  try {
    const value: unknown = JSON.parse(data);
    if (!value || typeof value !== "object" || !("changes" in value) || !("availability" in value)) return null;
    return value as LiveSeatsMessage;
  } catch {
    return null;
  }
}

/**
 * A first scan at the door, published to the performance room too (design doc 12 M5.4). That room is
 * followed by buyers as well, so this carries ids and a time only — never a name, an order or a code.
 */
export type CheckInMessage = { seatId: string | null; ticketId: string; checkedInAt: string };

/** A parsed check-in message, or null when it is not one. */
export function parseCheckInMessage(data: string): CheckInMessage | null {
  try {
    const value: unknown = JSON.parse(data);
    if (!value || typeof value !== "object") return null;
    const { seatId, ticketId, checkedInAt } = value as Record<string, unknown>;
    if ((seatId !== null && typeof seatId !== "string") || typeof ticketId !== "string" || typeof checkedInAt !== "string") return null;
    return { seatId, ticketId, checkedInAt };
  } catch {
    return null;
  }
}

/**
 * Messages to one room that arrived together, as few as possible: seat messages next to each other become
 * one (each seat's last status, the last availability), so a burst of holds costs every browser one event.
 * Anything else stays as it was, in order.
 */
export function mergeLiveMessages(batch: readonly string[]): string[] {
  const out: (string | LiveSeatsMessage)[] = [];
  for (const data of batch) {
    const message = parseLiveSeatsMessage(data);
    const last = out.at(-1);
    if (message && last !== undefined && typeof last !== "string")
      out[out.length - 1] = { ...message, changes: { ...last.changes, ...message.changes } };
    else out.push(message ?? data);
  }
  return out.map((m) => (typeof m === "string" ? m : JSON.stringify(m)));
}

/**
 * Live messages that arrive while the whole picture (a snapshot) is being read. Applying the snapshot when it comes
 * would undo them: a seat taken a moment ago would show as free again. So they wait, and are applied on top of the
 * snapshot, in order. Messages about changes the snapshot already holds are applied twice, which changes nothing:
 * each one sets a status. Only the last load counts: an older answer that comes later is dropped.
 */
export function createSnapshotBuffer<M>() {
  let load = 0;
  let waiting: M[] | null = null;
  return {
    /** A load starts: from now on, messages wait. Returns its number, for `finish`. */
    begin(): number {
      waiting ??= [];
      return ++load;
    },
    /** True when the message can be applied now; else it waits for the snapshot. */
    hear(message: M): boolean {
      if (!waiting) return true;
      waiting.push(message);
      return false;
    },
    /**
     * The load answered (or failed): the messages to apply after its snapshot, in order. Null when a newer load is
     * still running: then this answer is stale and its snapshot is not applied either.
     */
    finish(id: number): M[] | null {
      if (id !== load) return null;
      const replay = waiting ?? [];
      waiting = null;
      return replay;
    },
  };
}
