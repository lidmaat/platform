import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { RichText } from "@/components/common/rich-text";
import { SaleBadge } from "@/components/public/availability";
import { FlexPasses } from "@/components/public/flex-passes";
import { buttonVariants } from "@/components/ui/button";
import { formatAddress, routeUrl } from "@/core/address";
import { ROUTES, orderHref } from "@/core/constants";
import { earlyText, passText, slotDays } from "@/core/events";
import { zonedParts } from "@/core/time";
import { resolveText } from "@/core/text";
import { findPublicEvent, type PublicEvent } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";
import { sharePreview } from "../../share";

async function load(slug: string): Promise<PublicEvent> {
  await connection();
  const found = await findPublicEvent(slug);
  if (!found) notFound();
  // A slug the organization changed: the old link keeps working.
  if ("redirect" in found) permanentRedirect(ROUTES.publicEvent(found.redirect));
  return found;
}

export async function generateMetadata({ params }: PageProps<"/e/[slug]">): Promise<Metadata> {
  const [event, t, locale, format, { fallback, timeZone }] = await Promise.all([
    params.then((p) => load(p.slug)),
    getTranslations("public"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
  ]);
  const title = resolveText(event.title, locale, fallback);
  // The dates to come; of an event that is over, all of them.
  const going = event.performances.filter((p) => p.sale !== "cancelled");
  const toCome = going.filter((p) => p.sale !== "ended");
  const [first, ...others] = toCome.length > 0 ? toCome : going;
  const last = others.at(-1);
  const when = !first
    ? ""
    : last
      ? t("fromTo", {
          from: format.dateTime(first.startsAt, { day: "numeric", month: "long", timeZone }),
          to: format.dateTime(last.startsAt, { day: "numeric", month: "long", year: "numeric", timeZone }),
        })
      : format.dateTime(first.startsAt, { dateStyle: "full", timeStyle: "short", timeZone });
  const description = [when, resolveText(event.subtitle, locale, fallback)].filter(Boolean).join(" · ");
  return { title, ...(await sharePreview({ title, description, path: ROUTES.publicEvent(event.slug), image: event.image })) };
}

// The event page: the title on top, the general information on the left (photo, showtimes,
// location, price, the order button) and the description next to it; on a phone they follow
// each other: title, photo and information, description.
export default async function EventPage({ params }: PageProps<"/e/[slug]">) {
  const event = await load((await params).slug);
  const [t, tEntry, tEarly, locale, format, { fallback, timeZone }] = await Promise.all([
    getTranslations("public"),
    getTranslations("public.entry"),
    getTranslations("public.early"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
  ]);
  const doc = event.description[locale] ?? event.description[fallback];
  const subtitle = resolveText(event.subtitle, locale, fallback);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  // The venues of its performances, each once (most events have one).
  const venues = [...new Map(event.performances.flatMap((p) => (p.venue ? [[p.venue.name, p.venue] as const] : []))).values()];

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
            className="aspect-video w-full rounded-xl object-cover"
          />
        )}

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
          <p className="text-sm font-semibold">
            {event.fromPriceCents !== null ? t("fromPrice", { price: euros(event.fromPriceCents) }) : event.hasFreeTickets ? t("free") : ""}
          </p>
          {event.sale === "open" ? (
            <Link href={orderHref(event.slug, event.performances)} className={buttonVariants({ className: "h-11 px-4 text-base" })}>
              {t("orderTickets")}
            </Link>
          ) : event.sale === "sold_out" ? (
            event.waitingList ? (
              <Link
                href={orderHref(event.slug, event.performances)}
                className={buttonVariants({ variant: "outline", className: "h-11 px-4 text-base" })}
              >
                {t("toWaitingList")}
              </Link>
            ) : (
              <SaleBadge sale="open" availability="sold_out" />
            )
          ) : (
            <p className="text-sm text-muted-foreground">{t("noneToOrder")}</p>
          )}
        </section>

        <section className="space-y-5 rounded-xl border bg-card p-4">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-muted-foreground">{t("playDates")}</h2>
            <ul className="space-y-1.5 text-sm">
              {slotDays(event.performances, timeZone).map((slots) => {
                // Of a day with time slots, the one that says most: one with places, else one on sale.
                const p = slots.find((s) => s.availability === "available") ?? slots.find((s) => s.sale === "open") ?? slots[0]!;
                const last = slots.at(-1)!;
                const start = format.dateTime(slots[0]!.startsAt, { dateStyle: "long", timeStyle: "short", timeZone });
                const when =
                  p.timeSlot && last.endsAt ? `${start} – ${format.dateTime(last.endsAt, { timeStyle: "short", timeZone })}` : start;
                const href = p.timeSlot
                  ? ROUTES.publicCalendar(event.slug, zonedParts(p.startsAt, timeZone).day)
                  : ROUTES.publicPerformance(event.slug, p.slug);
                return (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3">
                    <span>
                      {p.sale === "open" ? (
                        <Link href={href} className="inline-block py-0.5 underline underline-offset-2">
                          {when}
                        </Link>
                      ) : (
                        when
                      )}
                    </span>
                    {(p.sale !== "open" || p.availability !== "available") && <SaleBadge sale={p.sale} availability={p.availability} />}
                  </li>
                );
              })}
            </ul>
          </div>

          {event.passes.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-muted-foreground">{t("passes.title")}</h2>
              <ul className="space-y-3 text-sm">
                {event.passes.map((p) => {
                  const name = resolveText(p.name, locale, fallback);
                  return (
                    <li key={p.id}>
                      <span className="flex flex-wrap justify-between gap-x-3 font-medium">
                        {p.performanceSlug ? (
                          <Link
                            href={ROUTES.publicPerformance(event.slug, p.performanceSlug)}
                            className="inline-block py-0.5 underline underline-offset-2"
                          >
                            {name}
                          </Link>
                        ) : (
                          name
                        )}
                        <span className="tabular-nums">{p.priceCents === null ? t("free") : euros(p.priceCents)}</span>
                      </span>
                      {p.visits && <span className="block">{t("visitsHint", { count: p.visits })}</span>}
                      <span className="block text-muted-foreground">{passText(p.dates, format, tEntry, timeZone)}</span>
                      {p.early && (
                        <span className="block text-muted-foreground">
                          {earlyText(p.early, euros(p.early.regularCents), format, tEarly, timeZone)}
                        </span>
                      )}
                      {!p.performanceSlug && <span className="block">{t("passes.unavailable")}</span>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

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

        {event.flexPasses.length > 0 && (
          <FlexPasses eventSlug={event.slug} passes={event.flexPasses} fallback={fallback} timeZone={timeZone} />
        )}
      </aside>

      {doc && <RichText doc={doc} images={event.descriptionImages} className="rich-text lg:col-start-2 lg:row-start-2" />}
    </div>
  );
}
