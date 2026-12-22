import { type Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/modules/auth/session";
import { loadDate } from "../../load";
import { GuestList } from "../guest-list";
import { hallFor } from "../hall-data";

// Who is coming to a date: the list for at the door.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("events"))("date.guests") };
}

export default async function DateGuestsPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/[date]/guests">) {
  await requireStaffPage("orders.view");
  const { slug, date } = await params;
  const { performance } = await loadDate(slug, date);
  const data = await hallFor(performance.id);
  if (!data) notFound();
  return <GuestList room={data.hall.room} tickets={data.tickets} />;
}
