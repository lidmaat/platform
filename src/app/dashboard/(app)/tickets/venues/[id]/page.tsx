import { quietLink } from "@/lib/utils";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { isUuid } from "@/core/uuid";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { formatAddress } from "@/core/address";
import { getVenue } from "@/modules/venues";
import { listSeatingPlans } from "@/modules/venues";
import { SeatingPlanList } from "./seating-plan-list";

// One venue with its seating plans (admin only; ids in admin URLs are fine, they never
// reach buyers).

export async function generateMetadata({ params }: PageProps<"/dashboard/tickets/venues/[id]">): Promise<Metadata> {
  if (!(await staffCan("venues.manage"))) return {};
  const { id } = await params;
  // Like the page itself: an id that is no uuid is not looked up (and database errors are not swallowed).
  const venue = isUuid(id) ? await getVenue(id) : null;
  return { title: venue?.name };
}

export default async function VenuePage({ params }: PageProps<"/dashboard/tickets/venues/[id]">) {
  await requireStaffPage("venues.manage");
  const { id } = await params;
  const venue = isUuid(id) ? await getVenue(id) : null;
  if (!venue) notFound();
  const [t, plans] = await Promise.all([getTranslations("seatingPlans"), listSeatingPlans(venue.id)]);

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Link href={ROUTES.venues} className={quietLink}>
          ← {t("backToVenues")}
        </Link>
        <h1 className="text-2xl font-semibold">{venue.name}</h1>
        {venue.address && <p className="text-muted-foreground">{formatAddress(venue.address)}</p>}
      </div>
      <SeatingPlanList venueId={venue.id} archived={venue.archived} plans={plans} />
    </div>
  );
}
