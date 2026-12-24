"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { ROUTES } from "@/core/constants";
import { CURRENCY } from "@/core/money";
import { apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";
import type { components } from "@/api/openapi-types";

type Impact = components["schemas"]["PerformanceCancelImpact"];
type Result = components["schemas"]["CancelPerformanceResult"];

/**
 * Cancelling a performance of a published event. Shows what it touches (orders, tickets, money), cancels those orders
 * for their tickets of this date (the buyers get a mail) and, when asked and allowed, pays the money back through the
 * payment provider. Afterwards it says what happened, so nothing has to be searched for.
 */
export function CancelPerformanceDialog(props: {
  /** The performance to cancel; null while the dialog is closed. */
  performanceId: string | null;
  when: string;
  eventSlug: string;
  /** The staff member may pay money back (`orders.refund`). */
  canRefund: boolean;
  onClose: () => void;
}) {
  // A new body (and so new state) for each performance.
  return props.performanceId === null ? null : <CancelBody key={props.performanceId} {...props} performanceId={props.performanceId} />;
}

function CancelBody({
  performanceId,
  when,
  eventSlug,
  canRefund,
  onClose,
}: {
  performanceId: string;
  when: string;
  eventSlug: string;
  canRefund: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("events.performance.cancel");
  const format = useFormatter();
  const { run, pending, error } = useApiAction();
  const [impact, setImpact] = useState<Impact | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refund, setRefund] = useState(true);
  const [result, setResult] = useState<Result | null>(null);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: CURRENCY });

  useEffect(() => {
    let current = true;
    void apiRequest("GET", "/performances/{id}/cancel-impact", { params: { id: performanceId } }).then((answer) => {
      if (!current) return;
      if (answer.ok) setImpact(answer.data);
      else setLoadFailed(true);
    });
    return () => {
      current = false;
    };
  }, [performanceId]);

  const touches = (impact?.orders ?? 0) > 0;
  const money = (impact?.paidCents ?? 0) > 0;
  const payBack = refund && canRefund && !!impact?.canRefundViaProvider && money;

  async function confirm() {
    let answer: Result | null = null;
    const ok = await run(async () => {
      const response = await apiRequest("POST", "/performances/{id}/cancel", {
        params: { id: performanceId },
        body: { refund: payBack },
      });
      if (response.ok) answer = response.data;
      return response;
    });
    if (ok && answer) setResult(answer);
  }

  const done = result !== null;
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{done ? t("doneTitle", { when }) : t("title", { when })}</AlertDialogTitle>
          <AlertDialogDescription>
            {done
              ? result.orders === 0
                ? t("doneNone")
                : t("doneBody", { count: result.orders })
              : !impact && !loadFailed
                ? t("loading")
                : !touches
                  ? t("noOrders")
                  : t("body", { orders: impact!.orders, tickets: impact!.tickets })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {!done && !!impact?.passes && <p className="text-sm">{t("passes", { count: impact.passes })}</p>}

        {!done && touches && money && (
          <div className="space-y-2 text-sm">
            <p>{t("money", { amount: euros(impact!.paidCents) })}</p>
            {impact!.canRefundViaProvider && canRefund ? (
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} className="mt-0.5 size-4" />
                <span>
                  {t("refundNow")}
                  <span className="block text-muted-foreground">{t("refundNowHint")}</span>
                </span>
              </label>
            ) : (
              <p className="text-muted-foreground">{canRefund ? t("refundByHand") : t("refundNotAllowed")}</p>
            )}
          </div>
        )}

        {done && (
          <div className="space-y-2 text-sm">
            {result.refundedCents > 0 && <p>{t("refunded", { amount: euros(result.refundedCents) })}</p>}
            {result.pendingCents > 0 && <p>{t("pending", { amount: euros(result.pendingCents) })}</p>}
            {result.dueCents > 0 && <p>{t("due", { amount: euros(result.dueCents) })}</p>}
            {result.failed > 0 && (
              <Alert variant="destructive">
                <AlertDescription>{t("failed", { count: result.failed })}</AlertDescription>
              </Alert>
            )}
            {(result.dueCents > 0 || result.failed > 0) && (
              <Link href={ROUTES.eventOrders(eventSlug)} className="underline underline-offset-4">
                {t("toOrders")}
              </Link>
            )}
          </div>
        )}

        {loadFailed && (
          <Alert variant="destructive">
            <AlertDescription>{t("loadFailed")}</AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <AlertDialogFooter>
          {done ? (
            <Button type="button" onClick={onClose}>
              {t("close")}
            </Button>
          ) : (
            <>
              <AlertDialogCancel disabled={pending}>{t("keep")}</AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                disabled={pending || (!impact && !loadFailed)}
                aria-busy={pending}
                onClick={confirm}
              >
                {t("confirm")}
              </Button>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
