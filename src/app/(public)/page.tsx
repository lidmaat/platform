import { TicketIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { listPublicEvents } from "@/modules/events";
import { listOpenSubscriptions } from "@/modules/subscriptions";
import { getLocaleSettings, getOrganization } from "@/modules/organization/request";
import { organizationName } from "@/modules/organization";

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const org = await getOrganization();
  if (!org) return {};
  const t = await getTranslations("public");
  return { title: { absolute: `${t("whatsOn")} · ${organizationName(org, await getLocale())}` } };
}

// The front page: what is on, soonest first.
export default async function HomePage() {
  await connection();
  const org = await getOrganization();
  if (!org) redirect(ROUTES.setup);

  const [t, locale, format, { fallback, timeZone }, events, subscriptions] = await Promise.all([
    getTranslations("public"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
    listPublicEvents(),
    listOpenSubscriptions(),
  ]);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });

  return (
    <>
      <h1 className="mb-6 text-3xl font-bold text-brand-dark">{t("whatsOn")}</h1>
      {events.length === 0 ? (
        <p className="text-muted-foreground">{t("nothingYet")}</p>
      ) : (
        <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((e) => {
            const title = resolveText(e.title, locale, fallback);
            const subtitle = resolveText(e.subtitle, locale, fallback);
            const when =
              e.performanceCount === 1
                ? format.dateTime(e.firstStartsAt, { dateStyle: "full", timeZone })
                : t("fromTo", {
                    from: format.dateTime(e.firstStartsAt, { day: "numeric", month: "long", timeZone }),
                    to: format.dateTime(e.lastStartsAt, { day: "numeric", month: "long", year: "numeric", timeZone }),
                  });
            return (
              <li key={e.slug} className="overflow-hidden rounded-xl border bg-card">
                <Link
                  href={ROUTES.publicEvent(e.slug)}
                  className="group block h-full focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {e.image ? (
                    // Already resized WebP from /media; next/image would only resize it again.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={e.image.url}
                      srcSet={e.image.variants.map((v) => `${v.url} ${v.width}w`).join(", ")}
                      sizes="(min-width: 64rem) 20rem, (min-width: 40rem) 50vw, 100vw"
                      width={e.image.width}
                      height={e.image.height}
                      alt=""
                      className="aspect-video w-full object-cover"
                    />
                  ) : (
                    <div className="grid aspect-video w-full place-items-center bg-brand-tint text-brand" aria-hidden>
                      <TicketIcon className="size-10" strokeWidth={1.5} />
                    </div>
                  )}
                  <div className="space-y-2 p-4">
                    <h2 className="text-lg font-semibold group-hover:underline">{title}</h2>
                    {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
                    <p className="text-sm">{when}</p>
                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                      {e.sale !== "open" && (
                        <Badge variant={e.sale === "sold_out" ? "destructive" : "outline"}>
                          {e.salesStartAt
                            ? t("status.from", {
                                when: format.dateTime(e.salesStartAt, { day: "numeric", month: "long", timeZone }),
                              })
                            : t(`status.${e.sale}`)}
                        </Badge>
                      )}
                      {e.fromPriceCents !== null && <span>{t("fromPrice", { price: euros(e.fromPriceCents) })}</span>}
                      {e.fromPriceCents === null && e.hasFreeTickets && <span>{t("free")}</span>}
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {subscriptions.length > 0 && (
        <section aria-labelledby="subscriptions" className="mt-10 space-y-4">
          <h2 id="subscriptions" className="text-2xl font-bold text-brand-dark">
            {t("subscription.title")}
          </h2>
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {subscriptions.map((s) => (
              <li key={s.slug} className="rounded-xl border bg-card">
                <Link
                  href={ROUTES.publicSubscription(s.slug)}
                  className="group block h-full space-y-2 p-4 focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  <h3 className="text-lg font-semibold group-hover:underline">{resolveText(s.name, locale, fallback)}</h3>
                  <p className="text-sm">
                    {t("subscription.dates", { count: s.dates })}
                    {" · "}
                    {t("fromTo", {
                      from: format.dateTime(s.firstStartsAt, { day: "numeric", month: "long", timeZone }),
                      to: format.dateTime(s.lastStartsAt, { day: "numeric", month: "long", year: "numeric", timeZone }),
                    })}
                  </p>
                  {s.sale === "not_started" && <Badge variant="outline">{t("status.not_started")}</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
