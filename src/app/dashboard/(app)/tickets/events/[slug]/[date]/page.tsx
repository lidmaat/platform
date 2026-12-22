import { type Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { requireStaffPage } from "@/modules/auth/session";
import { loadDate } from "../load";
import { hallFor } from "./hall-data";
import { HallMap } from "./hall-map";

// The hall tab of a date: the seating plan, live.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("date.hall") };
}

export default async function DateHallPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/[date]">) {
  await requireStaffPage("orders.view");
  const { slug, date } = await params;
  const { event, performance } = await loadDate(slug, date);
  const data = await hallFor(performance.id);
  if (!data) notFound();
  const t = await getTranslations("hall");
  if (!data.hall.seats) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("noPlan")}{" "}
        <Link href={ROUTES.eventDateGuests(event.slug, performance.slug)} className="underline underline-offset-4">
          {t("toGuests")}
        </Link>
      </p>
    );
  }
  return (
    <HallMap
      room={data.hall.room}
      seats={data.hall.seats}
      holders={data.hall.holders}
      tickets={data.tickets}
      locale={data.locale}
      fallback={data.fallback}
    />
  );
}
