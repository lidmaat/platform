import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ROUTES } from "@/core/constants";
import { requireStaffPage } from "@/modules/auth/session";
import { buttonVariants } from "@/components/ui/button";
import { listVenues } from "@/modules/venues";
import { AddVenue, VenueList } from "./venues";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("venues");
  return { title: t("metaTitle") };
}

export default async function VenuesPage({ searchParams }: PageProps<"/dashboard/tickets/venues">) {
  await requireStaffPage("venues.manage");
  const showArchived = (await searchParams).archived === "1";
  const [t, venues] = await Promise.all([getTranslations("venues"), listVenues({ includeArchived: showArchived })]);

  return (
    <div className="space-y-8">
      <PageHeader title={t("title")} description={t("description")}>
        <AddVenue />
      </PageHeader>

      <VenueList venues={venues} />

      <Link
        href={showArchived ? ROUTES.venues : `${ROUTES.venues}?archived=1`}
        className={buttonVariants({ variant: "link", className: "px-0" })}
      >
        {showArchived ? t("hideArchived") : t("showArchived")}
      </Link>
    </div>
  );
}
