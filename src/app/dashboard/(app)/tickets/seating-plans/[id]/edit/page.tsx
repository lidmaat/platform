import { quietLink } from "@/lib/utils";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ROUTES } from "@/core/constants";
import { requireStaffPage, staffCan } from "@/modules/auth/session";
import { SeatingEditor } from "@/components/seating/seating-editor";
import { getLocaleSettings } from "@/modules/organization/request";
import { getSeatingPlan } from "@/modules/venues";

// The seating plan editor. Desktop and tablet only (design doc 08): on a phone the
// page says so instead.

const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

// generateMetadata and the page both ask for the plan: read it once per request.
const getPlan = cache(getSeatingPlan);

export async function generateMetadata({ params }: PageProps<"/dashboard/tickets/seating-plans/[id]/edit">): Promise<Metadata> {
  if (!(await staffCan("venues.manage"))) return {};
  const { id } = await params;
  const plan = isId(id) ? await getPlan(id) : null;
  const t = await getTranslations("seatingEditor");
  return { title: plan ? t("metaTitle", { name: plan.name }) : undefined };
}

export default async function EditSeatingPlanPage({ params }: PageProps<"/dashboard/tickets/seating-plans/[id]/edit">) {
  await requireStaffPage("venues.manage");
  const { id } = await params;
  const plan = isId(id) ? await getPlan(id) : null;
  if (!plan) notFound();
  const [t, locale, { fallback }] = await Promise.all([getTranslations("seatingEditor"), getLocale(), getLocaleSettings()]);

  return (
    <div className="space-y-4" data-wide>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-2xl font-semibold">{t("title", { name: plan.name })}</h1>
        <Link href={ROUTES.seatingPlan(plan.id)} className={quietLink}>
          ← {t("back")}
        </Link>
      </div>
      <p className="rounded-md border bg-muted p-4 text-sm md:hidden">{t("smallScreen")}</p>
      <div className="hidden md:block">
        <SeatingEditor
          planId={plan.id}
          planName={plan.name}
          initialLayout={plan.layout}
          initialRevision={plan.revision}
          locale={locale}
          fallback={fallback}
        />
      </div>
    </div>
  );
}
