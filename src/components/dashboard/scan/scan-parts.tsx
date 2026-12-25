"use client";

import { type ReactNode, type RefObject } from "react";
import { useLocale, useTranslations } from "next-intl";
import { LoaderIcon, QrCodeIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { type Problem } from "@/core/errors";
import { resolveText } from "@/core/text";
import { useProblemText } from "@/lib/forms";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatSeat, formatTicketType, useEntryText, useScanDates } from "./format";
import { hasTicket, type ApiScanResult } from "./scan-core";

// Presentational parts of the scan mode (scan-mode.tsx): the camera feed, the error alert, the screen-reader announcement.
// The scanning itself lives in useScanSession.

/** Says that the last scan was not processed, and why. */
export function ScanErrorAlert({ error, className }: { error: Problem | null; className?: string }) {
  const t = useTranslations("scan");
  const problemText = useProblemText();
  if (!error) return null;
  return (
    <Alert variant="destructive" className={className}>
      <AlertDescription>{t("scanFailed", { reason: problemText(error) })}</AlertDescription>
    </Alert>
  );
}

/**
 * Reads each result to a screen reader: what it was, whose ticket and which seat. Always on the page, also
 * without a result (a region that appears together with its text is often not read).
 */
export function ScanAnnouncement({ result }: { result: { outcome: ApiScanResult; sequence: number } | null }) {
  const t = useTranslations("scan");
  const locale = useLocale();
  const dates = useScanDates();
  const entryOf = useEntryText();
  const parts: string[] = [];
  if (result) {
    const { outcome } = result;
    parts.push(t(`result.${outcome.result}`));
    if (hasTicket(outcome) && outcome.ticket) {
      parts.push(outcome.ticket.attendeeName, formatTicketType(outcome.ticket.ticketTypeName, locale));
      if (outcome.ticket.seat) parts.push(formatSeat(outcome.ticket.seat));
    }
    if ("extra" in outcome) parts.push(resolveText(outcome.extra.name, locale, locale), outcome.extra.buyerName);
    const detail = outcome.result === "outside_hours" ? entryOf(outcome.entry) : resultDetail(outcome, t, dates.dateTime);
    if (detail) parts.push(detail);
  }
  return (
    <p role="status" aria-live="assertive" aria-atomic className="sr-only">
      {parts.join(", ")}
      {/* The same text twice is still read twice: every other time it ends in a no-break space. */}
      {result && result.sequence % 2 ? "\u00a0" : ""}
    </p>
  );
}

/** The line that belongs to one kind of result: which date the ticket is for, or when it was scanned first. */
function resultDetail(
  outcome: ApiScanResult,
  t: ReturnType<typeof useTranslations<"scan">>,
  dateTime: (date: string) => string,
): string | null {
  if (outcome.result === "wrong_performance" && outcome.performance)
    return t("resultDetails.wrong_performance", { date: dateTime(outcome.performance.startsAt) });
  if ((outcome.result === "duplicate" || outcome.result === "reentry") && outcome.firstCheckedIn)
    return t("resultDetails.duplicate", {
      when: dateTime(outcome.firstCheckedIn.at),
      by: outcome.firstCheckedIn.by ?? t("unknown"),
    });
  // A valid ticket answered as cancelled: its performance was cancelled.
  if (outcome.result === "cancelled" && outcome.ticketStatus === "valid") return t("resultDetails.performanceCancelled");
  return null;
}

/** The camera feed: video (or the error state) with the scan frame; `children` render as overlays. */
export function CameraFeed({
  videoRef,
  cameraError,
  onRetry,
  className,
  children,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  cameraError: "denied" | "unavailable" | null;
  /** Starts the camera again after an error. */
  onRetry?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("scan");
  return (
    // A size container: the scan frame is a square of the smaller side, whatever the feed's shape.
    <div className={cn("relative overflow-hidden rounded-lg border bg-black [container-type:size]", className)}>
      {cameraError ? (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center text-white">
          <QrCodeIcon aria-hidden className="size-16 text-white/70" />
          <p className="text-lg font-medium">{cameraError === "denied" ? t("cameraDenied") : t("cameraUnavailable")}</p>
          {cameraError === "denied" && <p className="text-sm">{t("cameraDeniedHint")}</p>}
          <p className="text-sm">{t("manualHint")}</p>
          {onRetry && (
            <Button type="button" onClick={onRetry} className="min-h-11 bg-white px-6 text-base text-foreground hover:bg-white/90">
              {t("cameraRetry")}
            </Button>
          )}
        </div>
      ) : (
        <video ref={videoRef} aria-label={t("cameraLabel")} className="h-full w-full object-cover" playsInline muted />
      )}
      {!cameraError && <ScanFrame />}
      {children}
    </div>
  );
}

/** The square frame in the middle of the camera that says "put the QR here": 80% of the smaller side, the region use-scan-session.ts scans. */
function ScanFrame() {
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2 size-[min(80cqw,80cqh)] -translate-x-1/2 -translate-y-1/2 rounded-lg border-4 border-white/80" />
  );
}

/** Shown over the camera while a scan is on its way: the answer can take a moment on a weak connection. */
export function CheckingHint() {
  const t = useTranslations("scan");
  return (
    <p className="absolute inset-x-0 bottom-3 flex items-center justify-center gap-2 text-sm font-medium text-white drop-shadow">
      <LoaderIcon aria-hidden className="size-4 animate-spin" />
      {t("checking")}
    </p>
  );
}
