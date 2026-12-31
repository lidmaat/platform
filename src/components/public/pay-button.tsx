"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { LEAVING, useProblemText, useSubmit } from "@/lib/forms";
import { apiRequest } from "@/lib/api-client";
import { BusyButton } from "@/components/common/busy-button";

/** After the address of an order page: starts the payment at once, for a buyer who comes from the checkout. */
export const PAY_NOW = "#pay";

/** Where a payment is made: a link, and for apps a QR code that holds an address. */
export type PaymentTarget = { checkoutUrl: string | null; qrPayload: string | null };

// "Pay": asks the server for the payment (a second click gets the same one back). A provider with an
// app (QR on a desktop, the link on a phone) is shown right here; one with a page of its own sends the
// buyer there. The order page follows the outcome by itself (order-live.tsx), and gives this a new `key`
// when the payment changes, so what it remembers never outlives the payment.
export function PayButton({ token, live }: { token: string; /** The payment that is open now, if any. */ live: PaymentTarget | null }) {
  const t = useTranslations("public.order");
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();
  const router = useRouter();
  const [target, setTarget] = useState<PaymentTarget | null>(live);
  const [automatic, setAutomatic] = useState(false);

  const pay = () =>
    submit(async () => {
      const result = await apiRequest("POST", "/orders/{token}/payments", { params: { token } });
      if (!result.ok) return problemText(result.problem);
      if (result.data.qrPayload) {
        setTarget({ checkoutUrl: result.data.checkoutUrl, qrPayload: result.data.qrPayload });
        return;
      }
      if (!result.data.checkoutUrl) return t("noPaymentLink");
      window.location.assign(result.data.checkoutUrl);
      return LEAVING;
    });

  // From the checkout ("continue to payment"): no second button to press. Once: it leaves the address first, so
  // coming back from the payment page, or a reload, shows the button instead of sending the buyer away again.
  const payNow = useEffectEvent(() => {
    if (window.location.hash !== PAY_NOW) return;
    window.history.replaceState(null, "", window.location.pathname);
    setAutomatic(true);
    void pay();
  });
  useEffect(() => {
    const start = setTimeout(payNow, 0);
    return () => clearTimeout(start);
  }, []);

  // Stable per payment, so the check below runs once per payment, not on every render.
  const liveKey = live ? `${live.checkoutUrl ?? ""}|${live.qrPayload ?? ""}` : null;

  useEffect(() => {
    if (!liveKey) return;
    // One check with the provider when the page opens while a payment is running (its message may have
    // been missed); no polling. A provider that is down must not break the page: a failure is ignored.
    void apiRequest("POST", "/orders/{token}/payments/refresh", { params: { token } }).then((result) => {
      if (result.ok) router.refresh();
    });
  }, [token, liveKey, router]);

  return (
    <div className="space-y-3">
      {automatic && pending && <p role="status">{t("openingPayment")}</p>}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {target?.qrPayload ? (
        <AppPayment target={target} />
      ) : (
        <BusyButton type="button" className="h-11 px-4 text-base" pending={pending} onClick={() => void pay()}>
          {target ? t("payResume") : t("pay")}
        </BusyButton>
      )}
    </div>
  );
}

/** The QR code for a banking app, and the link for someone who is on the phone with the app already. */
function AppPayment({ target }: { target: PaymentTarget }) {
  const t = useTranslations("public.order");
  // The QR library (~27 KB) is only needed here. Made on this device from the address; as an image, so nothing in it can run.
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void import("uqr").then(({ renderSVG }) => current && target.qrPayload && setQr(renderSVG(target.qrPayload, { border: 2 })));
    return () => {
      current = false;
    };
  }, [target.qrPayload]);
  const link = target.checkoutUrl ?? target.qrPayload;
  return (
    <div className="flex flex-col items-start gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center">
      {qr ? (
        // eslint-disable-next-line @next/next/no-img-element -- a data: URL, nothing to optimize
        <img
          alt={t("qrLabel")}
          src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`}
          className="size-44 shrink-0 rounded-lg bg-white p-2"
        />
      ) : (
        <div className="size-44 shrink-0 rounded-lg bg-muted" aria-hidden />
      )}
      <div className="space-y-3">
        <p className="text-sm">{t("scanQr")}</p>
        {link && (
          <a href={link} className={buttonVariants({ variant: "outline" })}>
            {t("openApp")}
          </a>
        )}
      </div>
    </div>
  );
}
