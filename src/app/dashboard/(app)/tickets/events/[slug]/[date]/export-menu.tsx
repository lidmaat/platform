"use client";

import { ChevronDownIcon, DownloadIcon, PencilIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ROUTES } from "@/core/constants";

// "Export" on top of a date: the guest list as CSV and, when the event has a design, the name cards to print.
// Who manages events and has no design yet gets the way to make one.

export function ExportMenu({
  performanceId,
  eventSlug,
  hasNameCard,
  canDesign,
}: {
  performanceId: string;
  eventSlug: string;
  hasNameCard: boolean;
  canDesign: boolean;
}) {
  const t = useTranslations("events.date");
  const locale = useLocale();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline">
            <DownloadIcon />
            {t("export")}
            <ChevronDownIcon />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem render={<a href={ROUTES.guestsCsv(performanceId, locale)} />}>
          <DownloadIcon />
          {t("exportGuests")}
        </DropdownMenuItem>
        {hasNameCard ? (
          <DropdownMenuItem render={<a href={ROUTES.nameCardsPdf(performanceId)} />}>
            <DownloadIcon />
            {t("exportNameCards")}
          </DropdownMenuItem>
        ) : (
          canDesign && (
            <DropdownMenuItem render={<Link href={ROUTES.eventNameCard(eventSlug)} />}>
              <PencilIcon />
              {t("designNameCards")}
            </DropdownMenuItem>
          )
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
