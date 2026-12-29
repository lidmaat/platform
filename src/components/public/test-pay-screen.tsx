"use client";

import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LEAVING, useSubmit } from "@/lib/forms";
import { BusyButton } from "@/components/common/busy-button";

// The test provider's "bank" (development and tests only): choose how the payment ends.
export function TestPayScreen({ providerPaymentId, returnUrl }: { providerPaymentId: string; returnUrl: string }) {
  const t = useTranslations("testPayment");
  const { pending, error, submit } = useSubmit();
  const choose = (outcome: "paid" | "failed" | "cancelled") =>
    submit(async () => {
      const res = await fetch(`/api/v1/test-payments/${encodeURIComponent(providerPaymentId)}/${outcome}`, { method: "POST" });
      if (!res.ok) return t("failed");
      window.location.assign(returnUrl);
      return LEAVING;
    });
  return (
    <div className="space-y-3">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <BusyButton type="button" pending={pending} onClick={() => void choose("paid")}>
          {t("paid")}
        </BusyButton>
        <BusyButton type="button" variant="outline" pending={pending} onClick={() => void choose("failed")}>
          {t("failedOutcome")}
        </BusyButton>
        <BusyButton type="button" variant="outline" pending={pending} onClick={() => void choose("cancelled")}>
          {t("cancelled")}
        </BusyButton>
      </div>
    </div>
  );
}
