"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { type Problem } from "@/core/errors";
import { scanSettingsCookie } from "@/core/scan-settings";
import { apiRequest, settle } from "@/lib/api-client";
import { type ScanPerformance } from "@/modules/orders";
import {
  createBeeper,
  defaultPerformanceId,
  hasTicket,
  initialScanState,
  isRepeatScan,
  resultToColor,
  scanReducer,
  vibrate,
  type ApiScanResult,
  type LastScan,
  type ScanCounts,
  type ScanSearchHit,
} from "./scan-core";

// One scanning session of /dashboard/tickets/scan (scan-client.tsx): the camera, the API calls, the repeat-scan guard and the beeps.
// What the screen shows is one state (`scanReducer`, scan-core.ts), so an answer that arrives late cannot overwrite a
// newer one.

/** After a scan that got no answer, how long until the camera may send the same QR again. */
const RETRY_AFTER_MS = 2000;
/** After an answer (or closing a card), how long decodes are ignored: the ticket is usually still in front of the camera. */
const PAUSE_AFTER_ANSWER_MS = 500;
const PAUSE_AFTER_DISMISS_MS = 100;

/**
 * Where QR codes are looked for: a centred square of this share of the video's smaller side — the white frame over the
 * feed (ScanFrame, scan-parts.tsx: 80cqw/80cqh) — scaled down to at most SCAN_REGION_PIXELS for speed.
 */
const SCAN_REGION = 0.8;
const SCAN_REGION_PIXELS = 600;

function scanRegion(video: HTMLVideoElement) {
  const side = Math.round(Math.min(video.videoWidth, video.videoHeight) * SCAN_REGION);
  const scaled = Math.min(side, SCAN_REGION_PIXELS);
  return {
    x: Math.round((video.videoWidth - side) / 2),
    y: Math.round((video.videoHeight - side) / 2),
    width: side,
    height: side,
    downScaledWidth: scaled,
    downScaledHeight: scaled,
  };
}

export type CameraError = "denied" | "unavailable";

/** Whether the browser was told not to give this page the camera; null when it cannot say. */
async function cameraPermission(): Promise<PermissionState | null> {
  try {
    return (await navigator.permissions.query({ name: "camera" })).state;
  } catch {
    return null;
  }
}

export type ScanSession = {
  /** The performance being scanned for (from the settings cookie, else running/next upcoming). */
  selectedPerformance: ScanPerformance | null;
  /** The counter to show: the last scan's while a result is up, else the last known one, else the page's. */
  counts: ScanCounts | null;
  cameraError: CameraError | null;
  /** Starts the camera again after an error (the person allowed it, or plugged one in). */
  retryCamera: () => void;
  /** A scan is on its way to the server. */
  checking: boolean;
  /** Why the last scan got no result (no connection, no access, too many requests); null once one does. */
  scanError: Problem | null;
  /** `sequence` counts the results of this session: two answers that read the same are still two. */
  scanResult: { outcome: ApiScanResult; counts: ScanCounts; sequence: number } | null;
  relatedTickets: ScanSearchHit[];
  videoRef: RefObject<HTMLVideoElement | null>;
  dismissResult: () => void;
  /** Scans a ticket picked in the manual search (its code), like the camera does with a QR. */
  scanCode: (code: string) => void;
  /** Scans for another performance from now on (remembered on this device, like the settings page does). */
  selectPerformance: (performanceId: string) => void;
  /** While true, decodes are ignored (a picker is open over the camera); the camera keeps running. */
  setPaused: (paused: boolean) => void;
};

export function useScanSession(performances: ScanPerformance[], initialPerformanceId: string | null): ScanSession {
  const [selectedPerformanceId, setSelectedPerformanceId] = useState<string | null>(initialPerformanceId);
  const [cameraError, setCameraError] = useState<CameraError | null>(null);
  // Bumped to start the camera again after an error.
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [state, dispatch] = useReducer(scanReducer, initialScanState);

  const videoRef = useRef<HTMLVideoElement>(null);
  // The last scan we sent: a QR held in front of the camera is decoded over and over, and only the
  // first decode may hit the API (the next answers would be `duplicate`).
  const lastScanRef = useRef<LastScan | null>(null);
  // Decodes are ignored until then (ms since epoch), and while a scan is on its way.
  const pausedUntilRef = useRef(0);
  const sendingRef = useRef(false);
  const requestRef = useRef(0);
  const pausedRef = useRef(false);
  // The scan callback reads the performance from here, so choosing another one does not restart the camera.
  const performanceIdRef = useRef(selectedPerformanceId);
  useEffect(() => {
    performanceIdRef.current = selectedPerformanceId;
  }, [selectedPerformanceId]);
  const hasPerformance = selectedPerformanceId !== null;
  const beeper = useMemo(() => (typeof window === "undefined" ? null : createBeeper()), []);
  useEffect(() => () => beeper?.close(), [beeper]);

  const selectedPerformance = useMemo(
    () => performances.find((p) => p.id === selectedPerformanceId) ?? null,
    [performances, selectedPerformanceId],
  );

  // Without a saved choice, fall back to the running or next upcoming performance
  useEffect(() => {
    if (selectedPerformanceId !== null) return;
    const frame = requestAnimationFrame(() => setSelectedPerformanceId(defaultPerformanceId(performances, new Date())));
    return () => cancelAnimationFrame(frame);
  }, [performances, selectedPerformanceId]);

  /** Sends one scan, from the camera (`qr`, with `last` for the repeat guard) or from the manual search (`code`). */
  const send = useCallback(
    (ticket: { qr: string } | { code: string }, performanceId: string, last: LastScan | null) => {
      sendingRef.current = true;
      const request = ++requestRef.current;
      dispatch({ type: "sent", request });

      void settle(() => apiRequest("POST", "/scan", { body: { ...ticket, performanceId, scannedAt: new Date().toISOString() } })).then(
        (result) => {
          sendingRef.current = false;
          if (!result.ok) {
            // Not scanned: the same QR counts again after a moment.
            if (last) last.retryAt = Date.now() + RETRY_AFTER_MS;
            dispatch({ type: "failed", request, problem: result.problem });
            return;
          }
          pausedUntilRef.current = Date.now() + PAUSE_AFTER_ANSWER_MS;
          const outcome = result.data;
          dispatch({ type: "answered", request, outcome });
          beeper?.beep(resultToColor(outcome.result));
          vibrate();

          // The other tickets of the same order, for the group at the door. An answer for an older scan is dropped.
          if (hasTicket(outcome) && outcome.ticket) {
            const { ticketId, orderNumber } = outcome.ticket;
            void apiRequest("GET", "/scan/performances/{id}/search", { params: { id: performanceId }, query: { q: orderNumber } }).then(
              (found) => {
                if (found.ok) dispatch({ type: "related", request, hits: found.data.filter((hit) => hit.ticketId !== ticketId) });
              },
            );
          }
        },
      );
    },
    [beeper],
  );

  const handleScan = useCallback(
    (qrText: string) => {
      const performanceId = performanceIdRef.current;
      const now = Date.now();
      if (!performanceId || pausedRef.current || sendingRef.current || now < pausedUntilRef.current) return;
      // Same QR as the last scan (still in front of the camera): do nothing.
      if (isRepeatScan(lastScanRef.current, qrText, performanceId, now)) return;
      const last: LastScan = { qr: qrText, performanceId };
      lastScanRef.current = last;
      send({ qr: qrText }, performanceId, last);
    },
    [send],
  );

  const scanCode = useCallback(
    (code: string) => {
      const performanceId = performanceIdRef.current;
      if (!performanceId || sendingRef.current) return;
      // A tap: the moment browsers let the beeps play. The ticket the camera saw last may count again after this.
      beeper?.prime();
      lastScanRef.current = null;
      send({ code }, performanceId, null);
    },
    [beeper, send],
  );

  // The camera runs while a performance is chosen. Every await checks whether the effect was cleaned up meanwhile (another
  // performance, leaving the page, React running it twice in development): then what was started is stopped again.
  useEffect(() => {
    if (!hasPerformance) return;
    let cancelled = false;
    let scanner: { stop: () => void; destroy: () => void } | null = null;

    void (async () => {
      try {
        const QrScanner = (await import("qr-scanner")).default;
        const video = videoRef.current;
        if (cancelled || !video) return;
        const instance = new QrScanner(video, (result) => handleScan(result.data), {
          preferredCamera: "environment",
          returnDetailedScanResult: true,
          maxScansPerSecond: 10,
          calculateScanRegion: scanRegion,
        });
        scanner = instance;
        await instance.start();
        if (cancelled) {
          instance.destroy();
          return;
        }
        // A webcam that tells no direction (a laptop's, above the screen) faces the person holding up the ticket: show
        // it as a mirror, so a ticket moved left moves left on screen. qr-scanner mirrors only cameras that say "user".
        const facing = (video.srcObject as MediaStream | null)?.getVideoTracks()[0]?.getSettings().facingMode;
        if (!facing && window.matchMedia("(pointer: fine)").matches) video.style.transform = "scaleX(-1)";
      } catch (err) {
        if (cancelled) return;
        scanner?.destroy();
        scanner = null;
        // qr-scanner reports every failure as "Camera not found."; whether the person refused it, the browser knows.
        const name = err instanceof Error || err instanceof DOMException ? err.name : "";
        const denied = name === "NotAllowedError" || name === "SecurityError" || (await cameraPermission()) === "denied";
        if (!cancelled) setCameraError(denied ? "denied" : "unavailable");
      }
    })();

    return () => {
      cancelled = true;
      scanner?.stop();
      scanner?.destroy();
    };
  }, [hasPerformance, handleScan, cameraAttempt]);

  const retryCamera = useCallback(() => {
    beeper?.prime();
    setCameraError(null);
    setCameraAttempt((n) => n + 1);
  }, [beeper]);

  const dismissResult = useCallback(() => {
    // A tap or key press: the moment browsers let the beeps play.
    beeper?.prime();
    pausedUntilRef.current = Date.now() + PAUSE_AFTER_DISMISS_MS;
    dispatch({ type: "dismissed" });
  }, [beeper]);

  const selectPerformance = useCallback((performanceId: string) => {
    document.cookie = scanSettingsCookie({ performanceId }, window.location.protocol === "https:");
    performanceIdRef.current = performanceId;
    lastScanRef.current = null;
    setSelectedPerformanceId(performanceId);
    dispatch({ type: "switched" });
  }, []);

  const setPaused = useCallback((paused: boolean) => {
    pausedRef.current = paused;
    // Closing the picker: the ticket in front of the camera is not scanned in the same moment.
    if (!paused) pausedUntilRef.current = Date.now() + PAUSE_AFTER_DISMISS_MS;
  }, []);

  const relatedTickets = state.related;

  return {
    selectedPerformance,
    // The counter follows the last scan while a result is shown, else the performance's own counts
    counts: state.result?.counts ?? state.counts ?? selectedPerformance?.counts ?? null,
    cameraError,
    retryCamera,
    checking: state.phase === "sending",
    scanError: state.error,
    scanResult: state.result,
    relatedTickets,
    videoRef,
    dismissResult,
    scanCode,
    selectPerformance,
    setPaused,
  };
}
