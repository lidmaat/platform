import { type Problem } from "@/core/errors";
import { LIVE_WINDOW_MS } from "@/core/events";
import { type LocalizedText } from "@/core/text";
import { type ScanPerformance } from "@/modules/orders";
import type { components } from "@/api/openapi-types";

// The pure parts of scanning for /dashboard/tickets/scan (scan-client.tsx): result mapping, grouping, the
// repeat-scan guard, the screen's state (scanReducer), beeps. Unit-tested in scan-helpers.test.ts.

// Type for the API's ScanResult which has ISO string dates
export type ApiScanResult = components["schemas"]["ScanResult"];
// Type for scan search hits
export type ScanSearchHit = components["schemas"]["ScanSearchHit"][number];

/**
 * Pick the default performance: currently running, else the next upcoming.
 * Pure: no side effects, same input → same output.
 */
export function defaultPerformanceId(performances: ScanPerformance[], now: Date): string | null {
  if (performances.length === 0) return null;

  // Find performances that are currently running (started, and still within LIVE_WINDOW_MS)
  const running = performances.filter((p) => p.startsAt <= now && now < new Date(p.startsAt.getTime() + LIVE_WINDOW_MS));
  if (running.length > 0) {
    // Return the one that started most recently (closest to now but in the past)
    return running.reduce((best, current) => (current.startsAt > best.startsAt ? current : best)).id;
  }

  // No running performance: pick the next upcoming (soonest startsAt in the future)
  const upcoming = performances.filter((p) => p.startsAt > now);
  if (upcoming.length > 0) {
    return upcoming.reduce((best, current) => (current.startsAt < best.startsAt ? current : best)).id;
  }

  // All performances are in the past (within 6h window) — pick the most recent
  return performances.reduce((best, current) => (current.startsAt > best.startsAt ? current : best)).id;
}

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
      return "green";
    case "duplicate":
      return "orange";
    case "wrong_performance":
    case "invalid":
    case "cancelled":
      return "red";
    default:
      return "red";
  }
}

export type ScanEventGroup = {
  eventId: string;
  eventSlug: string;
  eventTitle: LocalizedText;
  performances: ScanPerformance[];
};

/** Group the scannable performances by event, keeping the order of the list (soonest first). Pure. */
export function groupPerformancesByEvent(performances: ScanPerformance[]): ScanEventGroup[] {
  const groups = new Map<string, ScanEventGroup>();
  for (const p of performances) {
    const group = groups.get(p.eventId);
    if (group) group.performances.push(p);
    else groups.set(p.eventId, { eventId: p.eventId, eventSlug: p.eventSlug, eventTitle: p.eventTitle, performances: [p] });
  }
  return [...groups.values()];
}

/** The readable dropdown value of a performance: "<event-slug>/<performance-slug>", not the uuid. Pure. */
export function performanceValue(p: Pick<ScanPerformance, "eventSlug" | "slug">): string {
  return `${p.eventSlug}/${p.slug}`;
}

/**
 * The last scan we sent to the API, so the camera holding on the same QR does not scan it twice. `retryAt`: it got no
 * answer, and from that moment (ms since epoch) the same QR counts again.
 */
export type LastScan = { qr: string; performanceId: string; retryAt?: number };

/**
 * Whether this decode is the same scan as the last one we sent: the camera keeps decoding while the
 * ticket stays in front of it, and a second POST would turn `ok` into `duplicate`. Pure.
 */
export function isRepeatScan(last: LastScan | null, qr: string, performanceId: string, now = 0): boolean {
  if (last === null || last.qr !== qr || last.performanceId !== performanceId) return false;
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
  | { type: "dismissed" }
  /** Another performance is scanned for: nothing of the previous one stays on screen, and its answers are dropped. */
  | { type: "switched" };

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
      const counts = outcome.result === "invalid" ? { valid: 0, checkedIn: 0 } : outcome.counts;
      const sequence = state.sequence + 1;
      return {
        ...state,
        phase: "result",
        sequence,
        result: { outcome, counts, sequence },
        counts: outcome.result === "invalid" ? state.counts : counts,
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
    case "switched":
      // Request 0 is never sent, so an answer still on its way for the old performance no longer matches.
      return { ...initialScanState, sequence: state.sequence };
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
