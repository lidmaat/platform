import type { Metadata } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";
import { Section } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { CURRENCY } from "@/core/money";
import { can } from "@/core/security/permissions";
import { resolveText } from "@/core/text";
import { requireUserPage } from "@/modules/auth/session";
import { countFailedConfirmations, ticketsDashboard, type TicketsDashboard } from "@/modules/orders";
import { FailedMailsAlert } from "@/components/dashboard/failed-mails-alert";
import { getLocaleSettings } from "@/modules/organization/request";
import { newerRelease } from "@/modules/updates";
import { env } from "@/env";

// The start page of the dashboard, for everyone who signs in (design doc 14 §4, V3): an overview of what matters to you,
// even when most of it is still empty. Blocks, each only for who may see it: notifications (what needs a person),
// then one block per part of Lidmaat (Tickets now; the activities of your groups come with members).

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("dashboardHome");
  return { title: t("metaTitle") };
}

export default async function DashboardHomePage() {
  const { user, role } = await requireUserPage();
  const t = await getTranslations("dashboardHome");
  const tickets = role && can(role, "orders.view");
  const data = tickets ? await Promise.all([ticketsDashboard(), countFailedConfirmations()]) : null;
  // Only who runs the installation: a newer release to install by hand (images are pinned, nothing updates by itself).
  const update = role && can(role, "settings.manage") ? newerRelease() : null;

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">{t("greeting", { name: user.name })}</h1>
      {update && (
        <Alert>
          <AlertDescription>
            {t("updateAvailable", { version: update, current: env().APP_VERSION })}{" "}
            <a
              href={`https://github.com/lidmaat/platform/releases/tag/v${update}`}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline underline-offset-3"
            >
              {t("updateNotes")}
            </a>
          </AlertDescription>
        </Alert>
      )}
      {data && role ? (
        <>
          <Notifications attention={data[0].attention} failedMails={data[1]} canResend={can(role, "orders.create")} />
          <TicketsOverview data={data[0]} showMoney={can(role, "reports.view")} />
        </>
      ) : role ? (
        <p className="text-muted-foreground">{t("nothing")}</p>
      ) : (
        // Signed in without a role: nothing to manage (yet). An invitation, not an error.
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <p className="text-sm text-muted-foreground">{t("personalEmpty")}</p>
          <Link href={ROUTES.account} className={buttonVariants({ variant: "outline", size: "sm" })}>
            {t("toAccount")}
          </Link>
        </div>
      )}
    </div>
  );
}

/** What needs a person. For now: orders paid but not confirmed, and confirmations that did not go out. */
async function Notifications({ attention, failedMails, canResend }: { attention: number; failedMails: number; canResend: boolean }) {
  const t = await getTranslations("dashboardHome");
  return (
    <Section title={t("notificationsTitle")}>
      {attention === 0 && failedMails === 0 && <p className="text-sm text-muted-foreground">{t("noNotifications")}</p>}
      {attention > 0 && (
        <Alert variant="destructive">
          <AlertDescription>
            <Link href={`${ROUTES.orders}?attention=true`} className="underline underline-offset-4">
              {t("attention", { count: attention })}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {failedMails > 0 && <FailedMailsAlert count={failedMails} canResend={canResend} />}
    </Section>
  );
}

async function TicketsOverview({ data, showMoney }: { data: TicketsDashboard; showMoney: boolean }) {
  const [t, format, localeName, { fallback, timeZone }] = await Promise.all([
    getTranslations("dashboardHome"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const numbers: [string, string][] = [
    ...(showMoney
      ? ([[t("revenue"), format.number(data.revenueCents / 100, { style: "currency", currency: CURRENCY })]] as [string, string][])
      : []),
    [t("tickets"), format.number(data.tickets)],
    [t("orders"), format.number(data.orders)],
  ];

  return (
    <Section title={t("ticketsTitle")}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1">
        {numbers.map(([label, value]) => (
          <div key={label} className="rounded-xl border bg-card p-4">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-2">
        <h3 className="font-medium">{t("upcoming")}</h3>
        {data.upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noUpcoming")}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {data.upcoming.map((d) => (
              <li key={`${d.eventSlug}/${d.date}`}>
                <Link
                  href={ROUTES.eventDate(d.eventSlug, d.date)}
                  className="flex flex-wrap items-center gap-x-6 gap-y-1 p-4 hover:bg-muted/50"
                >
                  <span className="min-w-56 flex-1">
                    <span className="font-medium">{resolveText(d.eventTitle, locale, fallback)}</span>
                    <span className="block text-sm text-muted-foreground">
                      {format.dateTime(d.startsAt, {
                        weekday: "short",
                        day: "numeric",
                        month: "long",
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone,
                      })}
                    </span>
                  </span>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {t("dateCounts", { tickets: d.tickets, free: d.free })}
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
