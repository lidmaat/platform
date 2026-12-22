import { type Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireStaffPage } from "@/modules/auth/session";
import { getNameCard } from "@/modules/events";
import { loadEvent } from "../../load";
import { NameCardEditor } from "./name-card-editor";

// The name card of an event (design doc 05 §7), for who manages events: a background, the card size, and where the name and
// the seat go. Printing is per date (its Export menu).

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nameCard"))("metaTitle") };
}

export default async function NameCardPage({ params }: PageProps<"/dashboard/tickets/events/[slug]/name-card">) {
  await requireStaffPage("events.manage");
  const found = await loadEvent((await params).slug);
  const card = await getNameCard(found.id);
  return <NameCardEditor key={found.id} eventId={found.id} saved={card?.design ?? null} background={card?.background ?? null} />;
}
