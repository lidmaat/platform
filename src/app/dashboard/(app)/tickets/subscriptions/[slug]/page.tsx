import { BanknoteIcon, ExternalLinkIcon } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader, Section } from "@/components/dashboard/page-parts";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { can } from "@/core/security/permissions";
import { subscriptionStarted } from "@/core/subscriptions";
import { resolveText } from "@/core/text";
import { tableLink } from "@/lib/utils";
import { requireStaffPage } from "@/modules/auth/session";
import { getLocaleSettings } from "@/modules/organization/request";
import {
  getSubscription,
  listRenewals,
  listSubscriptions,
  type Subscription,
  type SubscriptionChoices,
  subscriptionChoices,
  subscriptionZones,
} from "@/modules/subscriptions";
import { SubscriptionForm } from "../subscription-form";
import { Renewals } from "./renewals";
import { SubscriptionActions } from "./subscription-actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("subscriptions"))("title") };
}

/** The plans to choose dates from, with this subscription's own dates in its plan: they may be over or cancelled. */
async function plansFor(s: Subscription): Promise<SubscriptionChoices> {
  const [plans, zones] = await Promise.all([subscriptionChoices(), subscriptionZones(s.id)]);
  const current = plans.find((p) => p.id === s.seatingPlanId) ?? {
    id: s.seatingPlanId,
    name: s.dates[0]?.venueName ?? "",
    zones,
    dates: [],
  };
  const missing = s.dates.filter((d) => !current.dates.some((c) => c.performanceId === d.performanceId));
  const dates = [...missing.map((d) => ({ ...d, draft: false })), ...current.dates].toSorted(
    (a, b) => a.startsAt.getTime() - b.startsAt.getTime(),
  );
  return [{ ...current, dates }, ...plans.filter((p) => p.id !== current.id)];
}

export default async function SubscriptionDetailPage({ params }: PageProps<"/dashboard/tickets/subscriptions/[slug]">) {
  const { role } = await requireStaffPage("orders.view");
  const subscription = await getSubscription({ slug: (await params).slug });
  if (!subscription) notFound();
  const mayManage = can(role, "events.manage");
  const [t, format, locale, { enabled, fallback, timeZone }, renewals, others, plans] = await Promise.all([
    getTranslations("subscriptions"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
    subscription.renewsId ? listRenewals(subscription.id) : [],
    mayManage || subscription.renewsId ? listSubscriptions() : [],
    mayManage ? plansFor(subscription) : [],
  ]);
  const name = resolveText(subscription.name, locale, fallback);
  const started = subscriptionStarted(subscription.dates, new Date());
  const live = subscription.status !== "draft";

  return (
    <div className="space-y-10">
      <div className="space-y-4">
        <Link href={ROUTES.subscriptions} className="text-sm underline underline-offset-4">
          {t("back")}
        </Link>
        <PageHeader title={name} description={t("soldCount", { count: subscription.sold })}>
          <SubscriptionActions
            id={subscription.id}
            name={name}
            status={subscription.status}
            locked={subscription.locked}
            mayManage={mayManage}
          />
        </PageHeader>
        {live && (
          <div className="flex flex-wrap gap-3">
            {can(role, "orders.create") && !started && (
              <Link href={ROUTES.subscriptionSell(subscription.slug)} className={buttonVariants({ variant: "outline" })}>
                <BanknoteIcon />
                {t("sell")}
              </Link>
            )}
            <a
              href={ROUTES.publicSubscription(subscription.slug)}
              target="_blank"
              rel="noopener"
              className={buttonVariants({ variant: "outline" })}
            >
              <ExternalLinkIcon />
              {t("publicPage")}
            </a>
          </div>
        )}
      </div>

      <Section title={t("datesTitle")} description={t("datesDescription")}>
        <ul className="space-y-1 text-sm">
          {subscription.dates.map((d) => (
            <li key={d.performanceId} className="flex flex-wrap gap-x-4">
              <span className="min-w-52 tabular-nums">
                {format.dateTime(d.startsAt, { dateStyle: "medium", timeStyle: "short", timeZone })}
              </span>
              <Link href={ROUTES.eventDate(d.eventSlug, d.performanceSlug)} className={tableLink}>
                {resolveText(d.eventTitle, locale, fallback)}
              </Link>
              {d.status === "cancelled" && <span className="text-muted-foreground">{t("cancelled")}</span>}
              {!d.live && <span className="text-muted-foreground">{t("notPublished")}</span>}
            </li>
          ))}
        </ul>
      </Section>

      {subscription.status === "published" && (mayManage || subscription.renewsId) && (
        <Renewals
          subscriptionId={subscription.id}
          slug={subscription.slug}
          renewUntil={subscription.renewUntil}
          from={others.find((o) => o.id === subscription.renewsId) ?? null}
          choices={others
            .filter((o) => o.id !== subscription.id && o.seatingPlanId === subscription.seatingPlanId && o.sold > 0)
            .map((o) => ({ id: o.id, name: resolveText(o.name, locale, fallback) }))}
          renewals={renewals.map((r) => (can(role, "orders.create") ? r : { ...r, token: null }))}
          mayManage={mayManage && !started}
          timeZone={timeZone}
          fallback={fallback}
        />
      )}

      {mayManage && (
        <SubscriptionForm subscription={subscription} plans={plans} locales={enabled} defaultLocale={fallback} timeZone={timeZone} />
      )}
    </div>
  );
}
