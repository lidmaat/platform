import { quietLink } from "@/lib/utils";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ROUTES } from "@/core/constants";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { PencilIcon } from "lucide-react";
import { SeatMap } from "@/components/seating/seat-map";
import { buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getLocaleSettings } from "@/modules/organization/request";
import { getVenue } from "@/modules/venues";
import { getSeatingPlan } from "@/modules/venues";

// One seating plan, shown (editing is on its own page).

const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

// generateMetadata and the page both ask for the plan: read it once per request.
const getPlan = cache(getSeatingPlan);

export async function generateMetadata({ params }: PageProps<"/dashboard/tickets/seating-plans/[id]">): Promise<Metadata> {
  if (!(await staffCan("venues.manage"))) return {};
  const { id } = await params;
  const plan = isId(id) ? await getPlan(id) : null;
  return { title: plan?.name };
}

export default async function SeatingPlanPage({ params }: PageProps<"/dashboard/tickets/seating-plans/[id]">) {
  await requireStaffPage("venues.manage");
  const { id } = await params;
  const plan = isId(id) ? await getPlan(id) : null;
  if (!plan) notFound();
  const [t, venue, locale, { fallback }] = await Promise.all([
    getTranslations("seatingPlans"),
    getVenue(plan.venueId),
    getLocale(),
    getLocaleSettings(),
  ]);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href={ROUTES.venue(plan.venueId)} className={quietLink}>
          ← {venue?.name}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">{plan.name}</h1>
          <Link href={ROUTES.seatingPlanEdit(plan.id)} className={buttonVariants()}>
            <PencilIcon />
            {t("edit")}
          </Link>
        </div>
        <p className="text-muted-foreground">{t("seatCount", { count: plan.seatCount })}</p>
      </div>
      {plan.issues.length > 0 && (
        <Alert>
          <AlertTitle>{t("issuesTitle")}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              {[...new Set(plan.issues.map((i) => i.code))].map((code) => (
                <li key={code}>{t(`issues.${code}` as "issues.no_seats")}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {plan.seatCount > 0 && (
        <SeatMap layout={plan.layout} locale={locale} fallback={fallback} title={t("mapTitle", { name: plan.name })} />
      )}
    </div>
  );
}
