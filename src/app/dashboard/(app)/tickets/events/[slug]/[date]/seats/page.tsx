import { type Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { requireStaffPage } from "@/modules/auth/session";
import { getPerformanceSeats } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";
import { loadDate } from "../../load";
import { SeatBlocker } from "./seat-blocker";

// Blocking seats of a date (only who manages events), and renewing its plan when the plan changed after publishing.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("date.seats") };
}

export default async function DateSeatsPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/[date]/seats">) {
  await requireStaffPage("events.manage");
  const { slug, date } = await params;
  const { performance } = await loadDate(slug, date);
  const [seats, localeName, { fallback }] = await Promise.all([getPerformanceSeats(performance.id), getLocale(), getLocaleSettings()]);
  if (!seats) notFound();
  return <SeatBlocker seats={seats} locale={isLocale(localeName) ? localeName : DEFAULT_LOCALE} fallback={fallback} />;
}
