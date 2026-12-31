"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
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
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ROUTES } from "@/core/constants";
import { apiRequest } from "@/lib/api-client";
import { LEAVING, useProblemText, useSubmit } from "@/lib/forms";
import { BusyButton } from "@/components/common/busy-button";

/** What someone on a waiting list can do: take the offered places to the checkout, or go off the list. */
export function WaitingActions({ token, offered }: { token: string; offered: boolean }) {
  const t = useTranslations("public.waiting");
  const router = useRouter();
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();

  const open = () =>
    submit(async () => {
      const result = await apiRequest("POST", "/waiting-list/open", { body: { token } });
      if (!result.ok) return problemText(result.problem);
      router.push(ROUTES.publicCheckout(result.data.eventSlug));
      return LEAVING;
    });
  const [asking, setAsking] = useState(false);
  const leave = () =>
    submit(async () => {
      const result = await apiRequest("POST", "/waiting-list/leave", { body: { token } });
      setAsking(false);
      if (!result.ok) return problemText(result.problem);
      router.refresh();
    });

  return (
    <div className="space-y-3">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {offered && (
          <BusyButton type="button" pending={pending} onClick={() => void open()}>
            {t("order")}
          </BusyButton>
        )}
        <BusyButton type="button" variant="outline" pending={pending} onClick={() => setAsking(true)}>
          {t(offered ? "decline" : "leave")}
        </BusyButton>
        <AlertDialog open={asking} onOpenChange={(open) => !pending && setAsking(open)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("leaveTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t(offered ? "declineBody" : "leaveBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>{t("stay")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" pending={pending} onClick={() => void leave()}>
                {t("leave")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
}
