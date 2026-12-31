"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocale, useTranslations } from "next-intl";
import { CheckIcon, CircleCheckIcon, CircleXIcon, Clock3Icon, LoaderIcon, PowerIcon, ScanLineIcon, SearchIcon } from "lucide-react";
import { BusyButton } from "@/components/common/busy-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { resolveText } from "@/core/text";
import { useProblemText } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { type ScanPerformance } from "@/modules/orders";
import { useScanDates } from "./format";
import { ManualSearch } from "./manual-search";
import { type ApiScanResult, hasTicket, resultToColor } from "./scan-core";
import { CameraFeed, CheckingHint, ScanAnnouncement, ScanErrorAlert } from "./scan-parts";
import { useOrderGroup } from "./use-order-group";
import { useScanSession } from "./use-scan-session";
import { COLOR_CLASSES, useVerdict, useWhatNow, type ScanColor } from "./verdict";

// The scan mode of /dashboard/tickets/scan (design doc 12 M5.3), over the whole screen: the camera, the verdict strip, the
// scanned ticket's order (let the others in one by one or all at once) and the last scans. Everything above the order
// takes the result's colour. Leaving it takes holding "Stop" for EXIT_HOLD_MS, so a tap at the door never drops you
// out of it. While on, the page asks for the screen to stay awake, and the browser's back button does not leave.

const EXIT_HOLD_MS = 1500;
const EXIT_HINT_MS = 6000;
const HISTORY_LENGTH = 12;

/** While on: full screen, the screen kept awake, and the back button kept on this page. */
function useKiosk(onBack: () => void) {
  const backRef = useRef(onBack);
  useEffect(() => {
    backRef.current = onBack;
  }, [onBack]);
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    // The browser lets go of the lock when the page is hidden (another app, a locked phone): asked again on coming back.
    const keepAwake = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock
        ?.request("screen")
        .then((sentinel) => {
          if (gone) void sentinel.release();
          else lock = sentinel;
        })
        .catch(() => {});
    };
    keepAwake();
    document.addEventListener("visibilitychange", keepAwake);
    // An extra history entry: "back" lands on it and we put it back, instead of leaving the page.
    window.history.pushState({ scanMode: true }, "");
    const onPop = () => {
      window.history.pushState({ scanMode: true }, "");
      backRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      gone = true;
      void lock?.release().catch(() => {});
      document.removeEventListener("visibilitychange", keepAwake);
      window.removeEventListener("popstate", onPop);
      // The extra entry stays: going back over it later just stays on this page.
    };
  }, []);
}

/** While the overlay is up: the focus is in it, the page behind it cannot be reached, and afterwards the focus goes back. */
function useOverlayFocus() {
  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = overlay.current;
    const before = document.activeElement;
    const behind = [...document.body.children].filter((el) => el !== node && !el.hasAttribute("inert"));
    for (const el of behind) el.setAttribute("inert", "");
    node?.focus();
    return () => {
      for (const el of behind) el.removeAttribute("inert");
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  return overlay;
}

export function ScanMode({
  performances,
  performanceId,
  onExit,
}: {
  performances: ScanPerformance[];
  performanceId: string;
  onExit: () => void;
}) {
  const t = useTranslations("scanMode");
  const tScan = useTranslations("scan");
  const locale = useLocale();
  const dates = useScanDates();
  const problemText = useProblemText();
  const session = useScanSession(performances, performanceId);
  const { selectedPerformance: performance, scanResult } = session;
  const group = useOrderGroup(scanResult, session.relatedTickets, performanceId, session.updateCounts);
  const verdictOf = useVerdict();
  const whatNowOf = useWhatNow();
  const [searchOpen, setSearchOpen] = useState(false);
  const [exitHint, setExitHint] = useState(false);
  useKiosk(useCallback(() => setExitHint(true), []));
  useEffect(() => {
    if (!exitHint) return;
    const timer = setTimeout(() => setExitHint(false), EXIT_HINT_MS);
    return () => clearTimeout(timer);
  }, [exitHint]);
  const overlay = useOverlayFocus();

  // A day with time slots has no one time to name.
  const startsAt = performance?.slots ? null : (performance?.startsAt ?? null);
  /** Whose ticket and which seat, or which extra and whose; null for a code that is neither. */
  const whoOf = (outcome: ApiScanResult) => {
    if ("extra" in outcome) return `${resolveText(outcome.extra.name, locale, locale)} · ${outcome.extra.buyerName}`;
    if (!hasTicket(outcome)) return null;
    const { attendeeName, seat } = outcome.ticket;
    return `${attendeeName}${seat ? ` · ${seat.groupLabel} ${seat.label}` : ""}`;
  };

  // The last scans of this session, newest first (added while rendering the new result).
  const [history, setHistory] = useState<{ sequence: number; color: ScanColor; text: string; time: string | null }[]>([]);
  if (scanResult && history[0]?.sequence !== scanResult.sequence) {
    const { outcome } = scanResult;
    const who = whoOf(outcome);
    const time =
      outcome.result === "ok"
        ? outcome.checkedInAt
        : outcome.result === "duplicate" || outcome.result === "reentry"
          ? outcome.firstCheckedIn.at
          : outcome.result === "extra_ok"
            ? outcome.handedOutAt
            : outcome.result === "extra_duplicate"
              ? outcome.handedOut.at
              : null;
    setHistory(
      [
        {
          sequence: scanResult.sequence,
          color: resultToColor(outcome.result),
          text: who ? `${who} – ${verdictOf(outcome, startsAt).title}` : t("historyInvalid"),
          time: time ? dates.time(time) : null,
        },
        ...history,
      ].slice(0, HISTORY_LENGTH),
    );
  }

  const who = scanResult && whoOf(scanResult.outcome);
  const verdict = scanResult ? verdictOf(scanResult.outcome, startsAt) : null;
  const whatNow = scanResult ? whatNowOf(scanResult.outcome) : null;
  const ticket = scanResult && hasTicket(scanResult.outcome) ? scanResult.outcome.ticket : null;
  const { counts } = session;
  const Icon = verdict?.color === "green" ? CircleCheckIcon : verdict?.color === "orange" ? Clock3Icon : CircleXIcon;
  // Everything above the order (bar, camera, verdict) takes the result's colour; dark while waiting.
  const tone = verdict ? COLOR_CLASSES[verdict.color].solid : "bg-backdrop text-white";
  const floating = group.pending.length > 0 || group.error !== null;

  const openSearch = (open: boolean) => {
    setSearchOpen(open);
    session.setPaused(open);
  };

  return createPortal(
    <div
      ref={overlay}
      tabIndex={-1}
      role="region"
      aria-label={t("modeLabel")}
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none"
    >
      <header className={cn("flex items-center gap-2 px-3 py-2 transition-colors", tone)}>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{performance ? resolveText(performance.eventTitle, locale, locale) : ""}</p>
          <p className="truncate text-sm text-white">
            {performance &&
              `${dates.day(performance.startsAt)} · ${performance.slots ? tScan("slots", { count: performance.slots }) : dates.time(performance.startsAt)}`}
          </p>
        </div>
        {counts && (
          <p className="shrink-0 rounded-full bg-black/25 px-3 py-1.5 text-sm font-semibold tabular-nums text-white">
            {t("counter", { count: counts.checkedIn, total: counts.valid })}
          </p>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 text-white hover:bg-black/15 hover:text-white"
          aria-label={t("search")}
          title={t("search")}
          onClick={() => openSearch(true)}
        >
          <SearchIcon />
        </Button>
        <HoldToExit onExit={onExit} highlighted={exitHint} />
      </header>

      {exitHint && (
        <p role="alert" className="bg-warning-soft px-4 py-2 text-center font-medium text-warning">
          {t("holdToExit")}
        </p>
      )}
      <ScanErrorAlert error={session.scanError} className="rounded-none" />
      <ScanAnnouncement result={scanResult} />

      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] landscape:grid-cols-[auto_minmax(0,1fr)] landscape:grid-rows-1">
        <div className={cn("flex justify-center px-3 pb-3 transition-colors landscape:h-full landscape:min-h-0 landscape:pt-0", tone)}>
          <CameraFeed
            videoRef={session.videoRef}
            cameraError={session.cameraError}
            onRetry={session.retryCamera}
            className="aspect-square h-[34dvh] max-w-full rounded-xl border-0 landscape:h-[calc(100dvh-5rem)] landscape:max-w-[60vw]"
          >
            {!session.cameraError && session.checking && <CheckingHint />}
          </CameraFeed>
        </div>

        <div className="relative flex min-h-0 flex-col">
          {verdict && scanResult ? (
            <div className={cn("flex items-center gap-3 px-4 py-3 transition-colors", tone)}>
              <Icon aria-hidden className="size-10 shrink-0" strokeWidth={2.2} />
              <div className="min-w-0 flex-1">
                <h2 className="font-heading text-3xl leading-tight font-bold">{verdict.title}</h2>
                <p className="truncate font-medium">{who ?? verdict.reason}</p>
                {who && <p className="text-sm">{verdict.reason}</p>}
              </div>
              <Button
                variant="outline"
                className="min-h-11 shrink-0 border-white/70 bg-transparent text-current hover:bg-black/15 hover:text-current"
                onClick={session.dismissResult}
              >
                {t("next")}
              </Button>
            </div>
          ) : (
            <div className={cn("flex items-center gap-3 px-4 py-3", tone)}>
              <ScanLineIcon aria-hidden className="size-10 shrink-0 text-white/75" />
              <div>
                <h2 className="font-heading text-2xl leading-tight font-bold">{t("idleTitle")}</h2>
                <p className="text-white">{t("idleHint")}</p>
              </div>
            </div>
          )}

          <div className={cn("min-h-0 flex-1 space-y-4 overflow-y-auto p-3", floating && "pb-28")}>
            {scanResult?.outcome.result === "duplicate" && (
              <p className={cn("rounded-lg px-4 py-3 text-lg font-semibold", COLOR_CLASSES.orange.soft)}>
                {t("firstScanAt")} {dates.time(scanResult.outcome.firstCheckedIn.at)} ·{" "}
                {scanResult.outcome.firstCheckedIn.by ? t("by", { name: scanResult.outcome.firstCheckedIn.by }) : t("byUnknown")}
              </p>
            )}
            {scanResult?.outcome.result === "wrong_performance" && (
              <p className={cn("rounded-lg px-4 py-3 text-lg font-semibold", COLOR_CLASSES.red.soft)}>
                {t("ticketIsFor")} {dates.day(scanResult.outcome.performance.startsAt)} ·{" "}
                {dates.time(scanResult.outcome.performance.startsAt)}
              </p>
            )}
            {whatNow && <p>{whatNow}</p>}

            {ticket && (
              <section aria-labelledby="scan-mode-order" className="overflow-hidden rounded-xl border bg-card">
                <div className="flex items-baseline justify-between gap-3 border-b px-4 py-3">
                  <h3 id="scan-mode-order" className="text-lg font-semibold tabular-nums">
                    {t("orderTitle", { number: ticket.orderNumber })}
                  </h3>
                  <p className="font-semibold tabular-nums">
                    {t("groupOfIn", { count: group.checkedInCount, total: group.members.length })}
                  </p>
                </div>
                <ul>
                  {group.members.map((m) => {
                    const canLetIn = group.pending.some((p) => p.id === m.id);
                    return (
                      <li
                        key={m.id}
                        className={cn("flex min-h-14 items-center gap-3 border-b px-4 py-2 last:border-b-0", m.current && "bg-muted/60")}
                      >
                        {m.checkedInAt ? (
                          <CheckIcon aria-hidden className="size-6 shrink-0 text-success" strokeWidth={2.6} />
                        ) : (
                          <span aria-hidden className="size-6 shrink-0 rounded-md border-2 border-input" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className={cn("truncate", m.current ? "font-semibold" : "font-medium")}>{m.name}</p>
                          <p className="truncate text-sm text-muted-foreground">
                            {m.ticketType}
                            {m.current && ` · ${t("thisTicket")}`}
                            {" · "}
                            {m.cancelled
                              ? t("memberCancelled")
                              : m.checkedInAt
                                ? t("memberIn", { time: dates.time(m.checkedInAt) })
                                : m.refused
                                  ? tScan(`result.${m.refused}`)
                                  : t("memberNotIn")}
                          </p>
                        </div>
                        <span className="shrink-0 font-semibold">{m.seat ?? ""}</span>
                        {canLetIn && (
                          <BusyButton
                            variant="outline"
                            className="min-h-11 shrink-0"
                            pending={group.busy}
                            onClick={() => void group.checkIn([m])}
                          >
                            {t("letIn")}
                          </BusyButton>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {group.extras.length > 0 && (
              <section aria-labelledby="scan-mode-extras" className="overflow-hidden rounded-xl border bg-card">
                <h3 id="scan-mode-extras" className="border-b px-4 py-3 text-lg font-semibold">
                  {t("extrasTitle")}
                </h3>
                <ul>
                  {group.extras.map((e) => {
                    const name = resolveText(e.name, locale, locale);
                    return (
                      <li
                        key={e.itemId}
                        className={cn("flex min-h-14 items-center gap-3 border-b px-4 py-2 last:border-b-0", e.current && "bg-muted/60")}
                      >
                        {e.handedOutAt ? (
                          <CheckIcon aria-hidden className="size-6 shrink-0 text-success" strokeWidth={2.6} />
                        ) : (
                          <span aria-hidden className="size-6 shrink-0 rounded-md border-2 border-input" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className={cn("truncate", e.current ? "font-semibold" : "font-medium")}>{name}</p>
                          {/* A status: the button is gone once it is handed out, so a screen reader hears this instead. */}
                          <p role="status" className="truncate text-sm text-muted-foreground">
                            {e.cancelled
                              ? t("memberCancelled")
                              : e.handedOutAt
                                ? t("extraHandedOut", { time: dates.time(e.handedOutAt) })
                                : t("extraNotHandedOut")}
                          </p>
                        </div>
                        {e.canHandOut && (
                          <Button
                            variant="outline"
                            className="min-h-11 shrink-0"
                            disabled={group.busy}
                            aria-label={t("handOutExtra", { name })}
                            onClick={() => void group.checkIn([{ id: e.itemId, code: e.code }])}
                          >
                            {t("handOut")}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            <section aria-labelledby="scan-mode-history" className="space-y-1">
              <h3 id="scan-mode-history" className="text-sm font-semibold text-muted-foreground">
                {t("historyTitle")}
              </h3>
              {history.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("historyEmpty")}</p>
              ) : (
                <ul>
                  {history.map((h) => (
                    <li key={h.sequence} className="flex min-h-10 items-center gap-3 border-b text-sm last:border-b-0">
                      <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full", COLOR_CLASSES[h.color].solid)} />
                      <span className="min-w-0 flex-1 truncate">{h.text}</span>
                      {h.time && <span className="shrink-0 text-muted-foreground tabular-nums">{h.time}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Floats over the bottom of the list, which scrolls on underneath it. */}
          {floating && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 space-y-2 p-3">
              {group.error && (
                <p role="alert" className="pointer-events-auto rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger shadow-md">
                  {t("groupFailed", { reason: problemText(group.error) })}
                </p>
              )}
              {group.pending.length > 0 && (
                <Button
                  className="pointer-events-auto min-h-14 w-full text-lg shadow-lg"
                  disabled={group.busy}
                  onClick={() => void group.checkIn(group.pending)}
                >
                  {group.busy && <LoaderIcon aria-hidden className="animate-spin" />}
                  {group.busy ? t("busy") : t("letRestIn", { count: group.pending.length })}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <Dialog open={searchOpen} onOpenChange={openSearch}>
        <DialogContent className="top-4 translate-y-0 sm:max-w-lg">
          <DialogTitle>{t("searchTitle")}</DialogTitle>
          <ManualSearch
            performanceId={performanceId}
            onPick={(code) => {
              openSearch(false);
              session.scanCode(code);
            }}
          />
        </DialogContent>
      </Dialog>
    </div>,
    document.body,
  );
}

/**
 * "Stop" that only works when held for EXIT_HOLD_MS (pointer, or Enter/Space held down). A click with neither (a screen
 * reader, voice or switch control: `detail` 0) cannot be held and leaves at once.
 */
function HoldToExit({ onExit, highlighted }: { onExit: () => void; highlighted: boolean }) {
  const t = useTranslations("scanMode");
  const fill = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animation = useRef<Animation | null>(null);

  const begin = () => {
    if (timer.current) return;
    animation.current =
      fill.current?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: EXIT_HOLD_MS, fill: "forwards" }) ?? null;
    timer.current = setTimeout(() => {
      timer.current = null;
      onExit();
    }, EXIT_HOLD_MS);
  };
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    animation.current?.cancel();
  };
  useEffect(() => cancel, []);

  return (
    <button
      type="button"
      aria-describedby="scan-mode-exit-hint"
      onPointerDown={begin}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        // Also while it repeats: the browser would turn it into a click.
        e.preventDefault();
        if (!e.repeat) begin();
      }}
      onKeyUp={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        // Else letting go of Space counts as a click.
        e.preventDefault();
        cancel();
      }}
      onClick={(e) => {
        if (e.detail === 0) onExit();
      }}
      onBlur={cancel}
      className={cn(
        "relative flex min-h-11 shrink-0 touch-none items-center gap-1.5 overflow-hidden rounded-lg border border-white/40 px-3 text-sm font-semibold select-none focus-visible:outline-white",
        highlighted && "ring-2 ring-white",
      )}
    >
      <span ref={fill} aria-hidden className="absolute inset-0 origin-left scale-x-0 bg-black/35" />
      <PowerIcon aria-hidden className="relative size-4" />
      <span className="relative">{t("exit")}</span>
      <span id="scan-mode-exit-hint" className="sr-only">
        {t("holdToExit")}
      </span>
    </button>
  );
}
