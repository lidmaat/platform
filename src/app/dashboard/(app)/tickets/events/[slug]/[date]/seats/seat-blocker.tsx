"use client";

import { BanIcon, CircleCheckIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useApiAction } from "@/lib/forms";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { isRenewalBlock } from "@/core/subscriptions";
import { MAX_BLOCK_REASON } from "@/core/constants";
import { SeatMap } from "@/components/seating/seat-map";
import { type SeatStatus } from "@/core/events";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Locale } from "@/core/locale";
import type { PerformanceSeats } from "@/modules/events";
import { apiRequest } from "@/lib/api-client";
import { listSeats } from "@/seating/layout";
import { BusyButton } from "@/components/common/busy-button";

/** Free and blocked seats can be picked; seats in a basket or sold cannot. */
const pickable = (state: SeatStatus) => state === "available" || state === "blocked";

/**
 * Pick seats on the plan, then block them (with a reason) or release them. Also before the event is
 * published: the first block makes this date's copy of the plan, so nobody can buy those seats once it opens.
 */
export function SeatBlocker({ seats, locale, fallback }: { seats: PerformanceSeats; locale: Locale; fallback: Locale }) {
  const t = useTranslations("events.seats");
  const { run, pending, error } = useApiAction();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [reason, setReason] = useState("");
  const [renewing, setRenewing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const states = useMemo(() => Object.fromEntries(seats.seats.map((s) => [s.key, s.status])), [seats.seats]);
  const labels = useMemo(
    () => new Map(listSeats(seats.layout).map((s) => [s.key, s.groupKind === "table" ? s.label : `${s.groupLabel}${s.label}`])),
    [seats.layout],
  );
  const blocked = seats.seats.filter((s) => s.status === "blocked");
  const byReason = new Map<string, string[]>();
  for (const s of blocked) {
    const why = isRenewalBlock(s.blockReason) ? t("keptForRenewal") : (s.blockReason ?? "");
    byReason.set(why, [...(byReason.get(why) ?? []), s.key]);
  }
  const pickedBlocked = [...picked].filter((k) => states[k] === "blocked").length;

  function toggle(key: string) {
    setMessage(null);
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function change(kind: "block" | "unblock") {
    const params = { id: seats.performanceId };
    const seatKeys = [...picked];
    let done = { changed: 0, skipped: 0, singles: 0 };
    const ok = await run(async () => {
      const result =
        kind === "block"
          ? await apiRequest("POST", "/performances/{id}/seats/block", { params, body: { seatKeys, reason: reason.trim() || null } })
          : await apiRequest("POST", "/performances/{id}/seats/unblock", { params, body: { seatKeys } });
      if (result.ok) done = result.data;
      return result;
    });
    if (!ok) return;
    setPicked(new Set());
    // What the server did, not what was picked: seats taken in the meantime are skipped.
    const changed = kind === "block" ? t("blockedDone", { count: done.changed }) : t("releasedDone", { count: done.changed });
    setMessage(
      [changed, done.skipped ? t("skipped", { count: done.skipped }) : "", done.singles ? t("singles", { count: done.singles }) : ""]
        .filter(Boolean)
        .join(" "),
    );
  }

  async function renew() {
    let dropped = 0;
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/performances/{id}/seats/renew", { params: { id: seats.performanceId } });
      if (result.ok) dropped = result.data.droppedBlocks;
      return result;
    });
    if (!ok) return;
    setRenewing(false);
    setPicked(new Set());
    setMessage(dropped ? t("renewedDropped", { count: dropped }) : t("renewed"));
  }

  return (
    <div className="space-y-4">
      {!seats.frozen && (
        <Alert>
          <AlertTitle>{t("notFrozenTitle")}</AlertTitle>
          <AlertDescription>{t("notFrozen")}</AlertDescription>
        </Alert>
      )}
      {seats.outdated && (
        <Alert>
          <AlertTitle>{t("outdatedTitle")}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{t("outdated")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => setRenewing(true)}>
              <RefreshCwIcon />
              {t("renew")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <SeatMap
          layout={seats.layout}
          locale={locale}
          fallback={fallback}
          title={seats.planName}
          states={states}
          selected={picked}
          onSeatClick={toggle}
          pickable={pickable}
          className="min-h-[24rem]"
        />
        <aside className="space-y-5" aria-label={t("panel")}>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted-foreground">{t("free")}</dt>
            <dd className="text-right font-medium tabular-nums">{seats.seats.filter((s) => s.status === "available").length}</dd>
            <dt className="text-muted-foreground">{t("blocked")}</dt>
            <dd className="text-right font-medium tabular-nums">{blocked.length}</dd>
          </dl>
          <div className="space-y-3 rounded-lg border p-3">
            <p role="status" className="sr-only">
              {picked.size ? t("picked", { count: picked.size }) : ""}
            </p>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">{picked.size ? t("picked", { count: picked.size }) : t("pickHint")}</p>
              {picked.size > 0 && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("clear")}
                  title={t("clear")}
                  onClick={() => setPicked(new Set())}
                >
                  <XIcon />
                </Button>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="block-reason">{t("reason")}</Label>
              <Input
                id="block-reason"
                value={reason}
                maxLength={MAX_BLOCK_REASON}
                placeholder={t("reasonPlaceholder")}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <BusyButton type="button" size="sm" pending={pending} disabled={picked.size === 0} onClick={() => change("block")}>
                <BanIcon />
                {t("block")}
              </BusyButton>
              <BusyButton
                type="button"
                size="sm"
                variant="outline"
                pending={pending}
                disabled={pickedBlocked === 0}
                onClick={() => change("unblock")}
              >
                <CircleCheckIcon />
                {t("release")}
              </BusyButton>
            </div>
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
              {message}
            </p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          {blocked.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold">{t("blockedList")}</h2>
              <ul className="space-y-2 text-sm">
                {[...byReason].map(([why, keys]) => (
                  <li key={why} className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{why || t("noReason")}</span>
                      <Button type="button" size="xs" variant="ghost" onClick={() => setPicked(new Set(keys))}>
                        {t("pickThese", { count: keys.length })}
                      </Button>
                    </div>
                    <p className="text-muted-foreground">{keys.map((k) => labels.get(k) ?? k).join(", ")}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
      <AlertDialog open={renewing} onOpenChange={(open) => !pending && setRenewing(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("renewTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("renewDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && renewing && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction pending={pending} onClick={renew}>
              {t("renew")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
