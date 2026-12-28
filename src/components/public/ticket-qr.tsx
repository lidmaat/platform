"use client";

import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A ticket's QR code; once the ticket is scanned it is blurred, and the eye shows it again. */
export function TicketQr({ src, scanned, number, count }: { src: string; scanned: boolean; number: number; count: number }) {
  const t = useTranslations("public.order");
  const [shown, setShown] = useState(false);
  const hidden = scanned && !shown;
  return (
    <div className="mb-2">
      <div className="relative mx-auto size-40">
        <div className="overflow-hidden rounded bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL, nothing to optimize */}
          <img
            src={src}
            alt={hidden ? "" : t("ticketQr", { number, count })}
            width={160}
            height={160}
            className={cn("size-40", hidden && "blur-md")}
          />
        </div>
        {scanned && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            // Beside the code once it is shown: on top of it, a scanner could not read it.
            className={cn("absolute size-11", hidden ? "inset-0 m-auto" : "top-0 left-full ml-1")}
            aria-label={t(hidden ? "showQr" : "hideQr", { number, count })}
            onClick={() => setShown(hidden)}
          >
            {hidden ? <EyeIcon /> : <EyeOffIcon />}
          </Button>
        )}
      </div>
      {/* Always there, so a screen reader hears it when the scan comes in. */}
      <p role="status" className="text-center font-semibold">
        {scanned && (
          <>
            <span className="sr-only">{t("ticketOf", { number, count })}: </span>
            {t("scanned")}
          </>
        )}
      </p>
    </div>
  );
}
