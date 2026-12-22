import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { RichText } from "@/components/common/rich-text";
import { SaleBadge } from "@/components/public/availability";
import { buttonVariants } from "@/components/ui/button";
import { formatAddress, routeUrl } from "@/core/address";
import { ROUTES } from "@/core/constants";
import { orderHref } from "@/core/public-links";
import { resolveText } from "@/core/text";
import { findPublicEvent, type PublicEvent } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";

async function load(slug: string): Promise<PublicEvent> {
  await connection();
  const found = await findPublicEvent(slug);
  if (!found) notFound();
  // A slug the organization changed: the old link keeps working.
  if ("redirect" in found) permanentRedirect(ROUTES.publicEvent(found.redirect));
  return found;
}

export async function generateMetadata({ params }: PageProps<"/e/[slug]">): Promise<Metadata> {
  const [event, locale, { fallback }] = await Promise.all([params.then((p) => load(p.slug)), getLocale(), getLocaleSettings()]);
  return { title: resolveText(event.title, locale, fallback) };
}

// The event page: the title on top, the general information on the left (photo, showtimes,
// location, price, the order button) and the description next to it; on a phone they follow
// each other: title, photo and information, description.
export default async function EventPage({ params }: PageProps<"/e/[slug]">) {
  const event = await load((await params).slug);
  const [t, locale, format, { fallback, timeZone }] = await Promise.all([
    getTranslations("public"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
  ]);
  const doc = event.description[locale] ?? event.description[fallback];
  const subtitle = resolveText(event.subtitle, locale, fallback);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  // The venues of its performances, each once (most events have one).
  const venues = [...new Map(event.performances.flatMap((p) => (p.venue ? [[p.venue.name, p.venue] as const] : []))).values()];
  const canOrder = event.performances.some((p) => p.sale === "open");

  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[20rem_1fr] lg:grid-rows-[auto_1fr]">
      <header className="space-y-2 lg:col-start-2 lg:row-start-1">
        <h1 className="border-b pb-4 text-3xl font-bold text-brand-dark">{resolveText(event.title, locale, fallback)}</h1>
        {subtitle && <p className="pt-2 text-lg text-muted-foreground">{subtitle}</p>}
      </header>

      <aside className="space-y-4 lg:col-start-1 lg:row-span-2 lg:row-start-1" aria-label={t("info")}>
        {event.image && (
          // Already resized WebP from /media; next/image would only resize it again.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={event.image.url}
            srcSet={event.image.variants.map((v) => `${v.url} ${v.width}w`).join(", ")}
            sizes="(min-width: 64rem) 20rem, 100vw"
            width={event.image.width}
            height={event.image.height}
            alt=""
            className="aspect-video w-full rounded-md object-cover"
          />
        )}

        <section className="space-y-5 rounded-xl border bg-card p-5 shadow-sm">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-muted-foreground">{t("playDates")}</h2>
            <ul className="space-y-1.5 text-sm">
              {event.performances.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3">
                  <span>
                    {p.sale === "open" ? (
                      <Link href={ROUTES.publicPerformance(event.slug, p.slug)} className="underline-offset-2 hover:underline">
                        {format.dateTime(p.startsAt, { dateStyle: "long", timeStyle: "short", timeZone })}
                      </Link>
                    ) : (
                      format.dateTime(p.startsAt, { dateStyle: "long", timeStyle: "short", timeZone })
                    )}
                  </span>
                  {(p.sale !== "open" || p.availability !== "available") && <SaleBadge sale={p.sale} availability={p.availability} />}
                </li>
              ))}
            </ul>
          </div>

          {venues.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-muted-foreground">{t("location")}</h2>
              {venues.map((v) => (
                <p key={v.name} className="text-sm">
                  <span className="font-medium">{v.name}</span>
                  {v.address && (
                    <>
                      <br />
                      {formatAddress(v.address)}{" "}
                      <a href={routeUrl(v.address)} target="_blank" rel="noopener noreferrer" className="underline">
                        {t("route")}
                      </a>
                    </>
                  )}
                </p>
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5 shadow-sm">
          <p className="text-sm font-semibold">
            {event.fromPriceCents !== null ? t("fromPrice", { price: euros(event.fromPriceCents) }) : event.hasFreeTickets ? t("free") : ""}
          </p>
          {canOrder ? (
            <Link href={orderHref(event.slug, event.performances)} className={buttonVariants()}>
              {t("orderTickets")}
            </Link>
          ) : (
            <p className="text-sm text-muted-foreground">{t("noneToOrder")}</p>
          )}
        </section>
      </aside>

      {doc && <RichText doc={doc} images={event.descriptionImages} className="prose max-w-none lg:col-start-2 lg:row-start-2" />}
    </div>
  );
}
