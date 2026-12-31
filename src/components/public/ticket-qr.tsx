"use client";

import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The QR code of a ticket or (`small`) an extra; once it is used it is blurred, and the eye shows it again. */
export function TicketQr({
  src,
  name,
  alt,
  used,
  small = false,
}: {
  src: string;
  /** "Ticket 1 of 2", or the name of the extra. */
  name: string;
  alt: string;
  /** What to say once it is used ("Scanned"); null while it is not. */
  used: string | null;
  small?: boolean;
}) {
  const t = useTranslations("public.order");
  const [shown, setShown] = useState(false);
  const hidden = used !== null && !shown;
  const pixels = small ? 112 : 160;
  return (
    <div className="mb-2">
      <div className={cn("relative mx-auto", small ? "w-28" : "w-40")}>
        <div className="overflow-hidden rounded bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL, nothing to optimize */}
          <img
            src={src}
            alt={hidden ? "" : alt}
            width={pixels}
            height={pixels}
            className={cn(small ? "size-28" : "size-40", hidden && "blur-md")}
          />
        </div>
        {used !== null && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            // Beside or below the code once it is shown: on top of it, a scanner could not read it.
            className={cn("size-11", hidden ? "absolute inset-0 m-auto" : small ? "mx-auto mt-1 flex" : "absolute top-0 left-full ml-1")}
            aria-label={t(hidden ? "showQr" : "hideQr", { name })}
            onClick={() => setShown(hidden)}
          >
            {hidden ? <EyeIcon /> : <EyeOffIcon />}
          </Button>
        )}
      </div>
      {/* Always there, so a screen reader hears it when the scan comes in. */}
      <p role="status" className="text-center font-semibold">
        {used !== null && (
          <>
            <span className="sr-only">{name}: </span>
            {used}
          </>
        )}
      </p>
    </div>
  );
}
