import { type Problem } from "@/core/errors";
import { type ScanPerformance } from "@/modules/orders";
import type { components } from "@/api/openapi-types";

// The pure parts of scanning for /dashboard/tickets/scan (scan-client.tsx): result mapping, the
// repeat-scan guard, the screen's state (scanReducer), beeps. Unit-tested in scan-helpers.test.ts.

// Type for the API's ScanResult which has ISO string dates
export type ApiScanResult = components["schemas"]["ScanResult"];
// Type for scan search hits
export type ScanSearchHit = components["schemas"]["ScanSearchHit"][number];

/**
 * The performances of today (or still running from yesterday evening) and the ones after, each in the list's order: the
 * picker on the scan page shows today first. "Today" is the device's own day. Pure.
 */
export function splitByToday(performances: ScanPerformance[], now: Date): { today: ScanPerformance[]; later: ScanPerformance[] } {
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const today: ScanPerformance[] = [];
  const later: ScanPerformance[] = [];
  for (const p of performances) (p.startsAt <= endOfDay ? today : later).push(p);
  return { today, later };
}

/** Map a scan result to a color: green for ok, orange for already scanned, red for the rest (design doc 05 §8). */
export function resultToColor(result: string): "green" | "orange" | "red" {
  switch (result) {
    case "ok":
    case "reentry":
    case "extra_ok":
      return "green";
    case "duplicate":
    case "extra_duplicate":
      return "orange";
    case "wrong_performance":
    case "invalid":
    case "cancelled":
    case "outside_hours":
    case "no_visits_left":
      return "red";
    default:
      return "red";
  }
}

/**
 * The last scan we sent to the API, so the camera holding on the same QR does not scan it twice. `retryAt`: it got no
 * answer, and from that moment (ms since epoch) the same QR counts again. `seenAt`: the last time the camera saw it.
 */
export type LastScan = { qr: string; performanceId: string; retryAt?: number; seenAt: number };

/** How long a ticket has to be away from the camera before it counts again: it may be a copy, or someone who comes back. */
const AWAY_MS = 3000;

/**
 * Whether this decode is the same scan as the last one we sent: the camera keeps decoding while the
 * ticket stays in front of it, and a second POST would turn `ok` into `duplicate`. Pure.
 */
export function isRepeatScan(last: LastScan | null, qr: string, performanceId: string, now = 0): boolean {
  if (last === null || last.qr !== qr || last.performanceId !== performanceId) return false;
  if (now - last.seenAt >= AWAY_MS) return false;
  return last.retryAt === undefined || now < last.retryAt;
}

export type ScanCounts = { valid: number; checkedIn: number };

/**
 * What the door screen shows, as one state (design doc 12 M5.3): waiting, a scan on its way, its result, or why it got none.
 * `request` is the scan the screen waits for: an answer to an older one is ignored. `sequence` counts the results, so
 * two that read the same are still announced twice.
 */
export type ScanState = {
  phase: "idle" | "sending" | "result" | "error";
  request: number;
  sequence: number;
  result: { outcome: ApiScanResult; counts: ScanCounts; sequence: number } | null;
  /** The performance's counter as the last answer gave it: it stays when the card is closed. */
  counts: ScanCounts | null;
  error: Problem | null;
  related: ScanSearchHit[];
};

export type ScanAction =
  | { type: "sent"; request: number }
  | { type: "answered"; request: number; outcome: ApiScanResult }
  | { type: "failed"; request: number; problem: Problem }
  | { type: "related"; request: number; hits: ScanSearchHit[] }
  | { type: "counted"; sequence: number; counts: ScanCounts }
  | { type: "dismissed" };

export const initialScanState: ScanState = { phase: "idle", request: 0, sequence: 0, result: null, counts: null, error: null, related: [] };

/** The door screen's state after an action. Pure. */
export function scanReducer(state: ScanState, action: ScanAction): ScanState {
  switch (action.type) {
    case "sent":
      // The card of the previous ticket stays until this one's answer replaces it.
      return { ...state, phase: "sending", request: action.request };
    case "answered": {
      if (action.request !== state.request) return state;
      const { outcome } = action;
      const counts = hasTicket(outcome) ? outcome.counts : { valid: 0, checkedIn: 0 };
      const sequence = state.sequence + 1;
      return {
        ...state,
        phase: "result",
        sequence,
        result: { outcome, counts, sequence },
        counts: hasTicket(outcome) ? counts : state.counts,
        error: null,
        related: [],
      };
    }
    case "failed":
      if (action.request !== state.request) return state;
      // The card on screen is of an earlier ticket: it must not pass for this one.
      return { ...state, phase: "error", result: null, error: action.problem, related: [] };
    case "related":
      if (action.request !== state.request || state.result === null) return state;
      return { ...state, related: action.hits };
    case "counted":
      // Someone else of the order was let in from the card of result `sequence`; a newer scan has newer counts.
      return action.sequence === state.sequence ? { ...state, counts: action.counts } : state;
    case "dismissed":
      return { ...state, phase: state.phase === "sending" ? "sending" : "idle", result: null, related: [] };
  }
}

// WebAudio beeps: different pitch per color
const BEEP_FREQUENCIES: Record<"green" | "orange" | "red", number> = {
  green: 800,
  orange: 400,
  red: 200,
} as const;

export type Beeper = {
  /** Lets the beeps play: call it from a tap or a key press (the browser may hold the sound back until then). */
  prime: () => void;
  beep: (color: "green" | "orange" | "red") => void;
  /** Lets go of the audio (the page is left). */
  close: () => void;
};

/**
 * The beeps of one scanning session, on one audio context: browsers allow only a few at a time (a new one per
 * scan went silent after a handful), and some only let it play once the user touched the page.
 */
export function createBeeper(): Beeper {
  let context: AudioContext | null = null;
  const open = (): AudioContext | null => {
    if (context) return context;
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    context = Context ? new Context() : null;
    return context;
  };
  return {
    prime() {
      try {
        void open()?.resume();
      } catch {
        // Audio not supported or blocked — silent failure
      }
    },
    beep(color) {
      try {
        const audio = open();
        if (!audio) return;
        if (audio.state === "suspended") void audio.resume();
        const oscillator = audio.createOscillator();
        const gainNode = audio.createGain();
        oscillator.connect(gainNode);
        gainNode.connect(audio.destination);
        oscillator.frequency.value = BEEP_FREQUENCIES[color];
        oscillator.type = "sine";
        gainNode.gain.value = 0.1;
        oscillator.start();
        oscillator.stop(audio.currentTime + 0.2);
      } catch {
        // Audio not supported or blocked — silent failure
      }
    },
    close() {
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}

export function vibrate(): void {
  try {
    if (navigator.vibrate) navigator.vibrate(50);
  } catch {
    // Vibration not supported or blocked — silent failure
  }
}

// Type guard to check if outcome has a ticket
export function hasTicket(outcome: ApiScanResult): outcome is Extract<ApiScanResult, { ticket: unknown }> {
  return "ticket" in outcome;
}

export type OrderExtra = {
  itemId: string;
  name: ScanSearchHit["ticketTypeName"];
  code: string;
  /** When it was handed out (ISO), null while not. */
  handedOutAt: string | null;
  cancelled: boolean;
  /** The extra whose code was just scanned. */
  current: boolean;
  canHandOut: boolean;
};

/**
 * The extras of the scanned order, out of what the search found (`related`); `handedOut`: those handed out from this
 * screen since, by item. After a ticket that may not go in they only show. Pure.
 */
export function orderExtras(outcome: ApiScanResult, related: ScanSearchHit[], handedOut: Record<string, string>): OrderExtra[] {
  const scanned = "extra" in outcome ? outcome.extra : hasTicket(outcome) ? outcome.ticket : null;
  if (!scanned) return [];
  const allowed = "extra" in outcome || ["ok", "duplicate", "reentry"].includes(outcome.result);
  // The search matches order numbers that merely contain the text too.
  return related
    .filter((hit) => hit.isExtra && hit.orderNumber === scanned.orderNumber)
    .map((hit) => {
      const handedOutAt = handedOut[hit.ticketId] ?? hit.checkedInAt;
      const cancelled = hit.status !== "valid";
      return {
        itemId: hit.ticketId,
        name: hit.ticketTypeName,
        code: hit.code,
        handedOutAt,
        cancelled,
        current: "itemId" in scanned && scanned.itemId === hit.ticketId,
        canHandOut: allowed && !cancelled && handedOutAt === null,
      };
    });
}
