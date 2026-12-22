"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { MailWarningIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";

/** As MAX_RESEND_AT_ONCE in src/modules/orders/failed-mails.ts (a module, not for the browser). */
const MAX_RESEND_AT_ONCE = 200;

// Orders whose confirmation did not go out (src/modules/orders/failed-mails.ts): on the overview and above the orders.
// `count` comes from the page; only someone who may send tickets again (orders.create) gets the button.

export function FailedMailsAlert({ count, canResend }: { count: number; canResend: boolean }) {
  const t = useTranslations("failedMails");
  // Not read again right away: the count would drop to 0 and take the result with it.
  const { run, pending, error } = useApiAction({ refresh: false });
  const [done, setDone] = useState<{ resent: number; skipped: number } | null>(null);

  async function resend() {
    let answer: { resent: number; skipped: number } | null = null;
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/order-mails/failed/resend");
      if (result.ok) answer = result.data;
      return result;
    });
    if (ok) setDone(answer);
  }

  if (done) {
    return (
      <Alert>
        <MailWarningIcon />
        <AlertDescription>
          {t("done", { count: done.resent })} {done.skipped > 0 && t("skipped", { count: done.skipped })}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant="destructive">
      <MailWarningIcon />
      <AlertTitle>{count > MAX_RESEND_AT_ONCE ? t("titleMany", { max: MAX_RESEND_AT_ONCE }) : t("title", { count })}</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>{t("text")}</p>
        {canResend && (
          <Button type="button" variant="outline" disabled={pending} aria-busy={pending} onClick={resend}>
            {t("resend")}
          </Button>
        )}
        {error && <p role="alert">{error}</p>}
      </AlertDescription>
    </Alert>
  );
}
