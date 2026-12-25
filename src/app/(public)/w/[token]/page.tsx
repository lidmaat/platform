import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { WaitingActions } from "@/components/public/waiting-actions";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { TOKEN_PATTERN } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { findWaiting } from "@/modules/waiting-list";

// Someone's place on a waiting list, from the link in their mail. The address is a secret: no search engine, no referrer.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.waiting");
  return { title: t("title"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

export default async function WaitingPage({ params }: PageProps<"/w/[token]">) {
  await connection();
  const { token } = await params;
  const found = TOKEN_PATTERN.test(token) ? await findWaiting(token) : null;
  if (!found) notFound();
  const [t, tMap, format, locale, { fallback, timeZone }] = await Promise.all([
    getTranslations("public.waiting"),
    getTranslations("seatMap"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const when = (at: Date) => format.dateTime(at, { dateStyle: "full", timeStyle: "short", timeZone });
  const open = found.standing === "waiting" || found.standing === "offered";

  return (
    <div className="max-w-2xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-3xl font-bold text-brand-dark">{t("title")}</h1>
        <p className="text-lg">
          {resolveText(found.eventTitle, locale, fallback)} · {when(found.startsAt)}
        </p>
      </header>
      <div className="space-y-3 rounded-xl border bg-card p-4">
        <p>{t(`standing.${found.standing}`, { count: found.quantity, until: found.offerUntil ? when(found.offerUntil) : "" })}</p>
        {found.seats.length > 0 && (
          <ul className="list-disc pl-5">
            {found.seats.map((s) => (
              <li key={`${s.groupLabel}/${s.label}`}>
                {s.groupKind === "table"
                  ? t("tableSeat", { table: s.groupLabel, seat: s.label })
                  : tMap("rowSeat", { row: s.groupLabel, seat: s.label })}
              </li>
            ))}
          </ul>
        )}
      </div>
      {open ? (
        <WaitingActions token={token} offered={found.standing === "offered"} />
      ) : (
        <Link href={ROUTES.publicEvent(found.eventSlug)} className={buttonVariants({ variant: "outline" })}>
          {t("toEvent")}
        </Link>
      )}
    </div>
  );
}
