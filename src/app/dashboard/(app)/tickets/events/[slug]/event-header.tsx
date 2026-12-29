"use client";

import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CalendarRangeIcon,
  CircleAlertIcon,
  CircleXIcon,
  CopyIcon,
  LockIcon,
  RocketIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";
import { useApiAction } from "@/lib/forms";
import { useFormatter, useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api-client";
import { useState } from "react";
import Link from "next/link";
import { ROUTES } from "@/core/constants";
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
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type EventStatus, type PublishCheck } from "@/core/events";
import { type Performance } from "@/modules/events";
import { BusyButton } from "@/components/common/busy-button";

/** The event has no season, but its first performance falls in one: offer to link it. */
export function SeasonHint({ eventId, seasonId, seasonName }: { eventId: string; seasonId: string; seasonName: string }) {
  const t = useTranslations("events.detail");
  const { run, pending, error } = useApiAction();
  return (
    <Alert>
      <CalendarRangeIcon />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{error ?? t("seasonHint", { season: seasonName })}</span>
        <BusyButton
          size="sm"
          variant="outline"
          pending={pending}
          onClick={() => run(() => apiRequest("PATCH", "/events/{id}", { params: { id: eventId }, body: { seasonId } }))}
        >
          {t("linkSeason")}
        </BusyButton>
      </AlertDescription>
    </Alert>
  );
}

/** Duplicate the event, or delete it while it is a draft. */
export function EventActions({ eventId, canDelete, title }: { eventId: string; canDelete: boolean; title: string }) {
  const t = useTranslations("events.detail");
  const { run, go, pending, error, clearError } = useApiAction({ refresh: false });
  const [confirming, setConfirming] = useState(false);

  async function duplicate() {
    let slug = "";
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/events/{id}/duplicate", { params: { id: eventId } });
      if (result.ok) slug = result.data.slug;
      return result;
    });
    if (ok) go(ROUTES.eventSettings(slug));
  }

  async function remove() {
    if (await run(() => apiRequest("DELETE", "/events/{id}", { params: { id: eventId } }))) go(ROUTES.events);
  }

  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <div className="flex gap-2">
        <BusyButton variant="outline" pending={pending} onClick={duplicate}>
          <CopyIcon />
          {t("duplicate")}
        </BusyButton>
        {canDelete && (
          <BusyButton
            variant="ghost"
            pending={pending}
            onClick={() => {
              clearError();
              setConfirming(true);
            }}
          >
            <Trash2Icon />
            {t("delete")}
          </BusyButton>
        )}
      </div>
      {error && !confirming && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <AlertDialog open={confirming} onOpenChange={(open) => !pending && setConfirming(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle", { title })}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" pending={pending} onClick={remove}>
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The event's status, the changes allowed from it, and the checklist before publishing. */
export function StatusActions({
  eventId,
  status,
  performances,
  zoneNames,
}: {
  eventId: string;
  status: EventStatus;
  performances: Performance[];
  /** By zone key, in the admin's language (for zone_not_for_sale). */
  zoneNames: Record<string, string>;
}) {
  const t = useTranslations("events.publish");
  const statuses = useTranslations("events.status");
  const format = useFormatter();
  const { run, pending, error, clearError } = useApiAction();
  const [check, setCheck] = useState<PublishCheck | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  // Taking an event off sale asks first; publishing has its checklist instead.
  const [confirming, setConfirming] = useState<"draft" | "archived" | null>(null);
  // Said by screen readers after a change: otherwise only the badge changes, silently.
  const [announced, setAnnounced] = useState("");

  async function change(to: EventStatus) {
    setAnnounced("");
    const ok = await run(() => apiRequest("POST", "/events/{id}/status", { params: { id: eventId }, body: { status: to } }));
    if (ok) setAnnounced(t("changed", { status: statuses(to) }));
    return ok;
  }
  const when = (id?: string) => {
    const p = performances.find((x) => x.id === id);
    return p ? format.dateTime(p.startsAt, { dateStyle: "medium", timeStyle: "short" }) : "";
  };

  async function openChecklist() {
    setLoading(true);
    setCheckFailed(false);
    const result = await apiRequest("GET", "/events/{id}/publish-check", { params: { id: eventId } });
    setLoading(false);
    if (result.ok) setCheck(result.data);
    else setCheckFailed(true);
  }

  function ask(to: "draft" | "archived") {
    clearError();
    setConfirming(to);
  }

  async function confirm() {
    if (confirming && (await change(confirming))) setConfirming(null);
  }

  async function publish() {
    if (await change("published")) setCheck(null);
  }

  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        <p role="status" className="sr-only">
          {announced}
        </p>
        <Badge variant={status === "published" ? "default" : "outline"}>{statuses(status)}</Badge>
        {(status === "draft" || status === "closed") && (
          <BusyButton pending={pending || loading} onClick={openChecklist}>
            <RocketIcon />
            {status === "draft" ? t("publish") : t("reopen")}
          </BusyButton>
        )}
        {status === "published" && (
          <BusyButton variant="outline" pending={pending} onClick={() => change("closed")}>
            <LockIcon />
            {t("close")}
          </BusyButton>
        )}
        {(status === "published" || status === "closed") && (
          <>
            <BusyButton variant="ghost" pending={pending} onClick={() => ask("draft")}>
              <Undo2Icon />
              {t("toDraft")}
            </BusyButton>
            <BusyButton variant="ghost" pending={pending} onClick={() => ask("archived")}>
              <ArchiveIcon />
              {t("archive")}
            </BusyButton>
          </>
        )}
        {status === "archived" && (
          <BusyButton variant="outline" pending={pending} onClick={() => change("closed")}>
            <ArchiveRestoreIcon />
            {t("unarchive")}
          </BusyButton>
        )}
      </div>
      {error && !check && !confirming && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {checkFailed && (
        <Alert variant="destructive">
          <AlertDescription>{t("checkFailed")}</AlertDescription>
        </Alert>
      )}

      <AlertDialog open={!!confirming} onOpenChange={(open) => !open && !pending && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirming === "archived" ? t("archiveTitle") : t("toDraftTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{confirming === "archived" ? t("archiveDescription") : t("toDraftDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction pending={pending} onClick={confirm}>
              {confirming === "archived" ? t("archive") : t("toDraft")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!check} onOpenChange={(open) => !open && !pending && setCheck(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("checkTitle")}</DialogTitle>
            <DialogDescription>{check?.problems.length ? t("checkBlocked") : t("checkReady")}</DialogDescription>
          </DialogHeader>
          {check && (
            <ul className="space-y-2 text-sm">
              {check.problems.map((p, i) => (
                <li key={`p${i}`} className="flex gap-2 text-destructive">
                  <CircleXIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    <span className="sr-only">{t("blocking")}: </span>
                    {t(`problems.${p.code}`, { when: when(p.performanceId) })}
                    {p.code === "no_payment_method" && (
                      <>
                        {" "}
                        <Link href={ROUTES.settingsPayments} className="underline underline-offset-4">
                          {t("toPayments")}
                        </Link>
                      </>
                    )}
                  </span>
                </li>
              ))}
              {check.warnings.map((w, i) => (
                <li key={`w${i}`} className="flex gap-2">
                  <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <span>
                    <span className="sr-only">{t("warning")}: </span>
                    {t(`warnings.${w.code}`, { when: when(w.performanceId), zone: (w.zoneKey && zoneNames[w.zoneKey]) ?? w.zoneKey ?? "" })}
                  </span>
                </li>
              ))}
              {check.problems.length === 0 && check.warnings.length === 0 && (
                <li className="flex gap-2">
                  <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
                  {t("allGood")}
                </li>
              )}
            </ul>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={pending} onClick={() => setCheck(null)}>
              {t("cancel")}
            </Button>
            <BusyButton pending={pending} disabled={!!check?.problems.length} onClick={publish}>
              <RocketIcon />
              {t("confirm")}
            </BusyButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
