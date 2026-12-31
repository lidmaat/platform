import { BackLink } from "@/components/common/back-link";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { PlacePicker } from "@/components/public/place-picker";
import { SeatPicker } from "@/components/public/seat-picker";
import { WaitingForm } from "@/components/public/waiting-form";
import { PriceTable } from "@/components/public/price-table";
import { SaleBadge } from "@/components/public/availability";
import { ROUTES } from "@/core/constants";
import { earlyText, entryText, passText } from "@/core/events";
import { eventJsonLd, jsonLdScript } from "@/core/structured-data";
import { resolveText } from "@/core/text";
import { zonedParts } from "@/core/time";
import { env } from "@/env";
import { findPublicPerformance, type PublicPerformancePage, type ZonePrice } from "@/modules/events";
import { organizationName } from "@/modules/organization";
import { getLocaleSettings, getOrganization } from "@/modules/organization/request";
import { previewImage, sharePreview } from "../../../share";

async function load(slug: string, date: string): Promise<PublicPerformancePage> {
  await connection();
  const found = await findPublicPerformance(slug, date);
  if (!found) notFound();
  // An event slug the organization changed: the old link keeps working.
  if ("redirect" in found) permanentRedirect(ROUTES.publicPerformance(found.redirect, date));
  return found;
}

export async function generateMetadata({ params }: PageProps<"/e/[slug]/[date]">): Promise<Metadata> {
  const { slug, date } = await params;
  const [page, locale, format, { fallback, timeZone }] = await Promise.all([
    load(slug, date),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
  ]);
  const when = format.dateTime(page.performance.startsAt, { dateStyle: "full", timeStyle: "short", timeZone });
  const title = `${resolveText(page.event.title, locale, fallback)} · ${when}`;
  const description =
    [page.performance.venue?.name, resolveText(page.event.subtitle, locale, fallback)].filter(Boolean).join(" · ") || when;
  const path = ROUTES.publicPerformance(page.event.slug, page.performance.slug);
  return { title, ...(await sharePreview({ title, description, path, image: page.event.image })) };
}

export default async function PerformancePage({ params }: PageProps<"/e/[slug]/[date]">) {
  const { slug, date } = await params;
  const page = await load(slug, date);
  const [t, tEntry, tEarly, locale, format, { fallback, timeZone }, org] = await Promise.all([
    getTranslations("public"),
    getTranslations("public.entry"),
    getTranslations("public.early"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
    getOrganization(),
  ]);
  const { performance: p, plan, zones, ticketTypes } = page;
  const name = (text: Parameters<typeof resolveText>[0]) => resolveText(text, locale, fallback);
  const entryOf = (tt: (typeof ticketTypes)[number]) =>
    tt.passDates
      ? [tt.visits && t("visitsHint", { count: tt.visits }), passText(tt.passDates, format, tEntry, timeZone)].filter(Boolean).join(" ")
      : entryText(tt, tEntry);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  const price = (value: number | null | "unavailable") =>
    value === "unavailable" ? t("notForSale") : value === null ? t("free") : euros(value);
  // A price per person first: a family ticket is chosen at checkout, for seats that were held at another price (holds.ts).
  const single = ticketTypes.some((tt) => tt.persons === 1) ? ticketTypes.map((tt) => tt.persons === 1) : ticketTypes.map(() => true);
  // A date that is cancelled or over has nothing to choose or to pay.
  const past = p.sale === "cancelled" || p.sale === "ended";
  const showPrices = ticketTypes.length > 0 && !past;
  const canOrder = p.sale === "open" && showPrices;
  const canWait = canOrder && page.waitingList && (p.availability === "sold_out" || p.availability === "all_held");
  // Per zone, what the cheapest ticket costs: for the "choose seats for me" dialog on the plan.
  const zonePrices = Object.fromEntries(
    zones.flatMap((z) => {
      const cents = z.prices.filter((v, i) => single[i] && v !== "unavailable").map((v) => (v as number | null) ?? 0);
      if (cents.length === 0) return [];
      const lowest = Math.min(...cents);
      const label = lowest === 0 ? t("free") : euros(lowest);
      return [[z.key, cents.every((c) => c === lowest) ? label : t("fromPrice", { price: label })]];
    }),
  );
  // What a seat costs when it is held, per zone ("" for seats without one): the first public ticket
  // type that sells in the zone — the same choice the server makes when holding (holds.ts). Shown on
  // hover over a seat, so the buyer sees the price before choosing.
  const seatPrices: Record<string, ZonePrice> = Object.fromEntries([
    ...zones.map((z) => [z.key, z.prices.find((v, i) => single[i] && v !== "unavailable") ?? ("unavailable" as const)]),
    ["", ticketTypes[single.indexOf(true)]?.priceCents ?? (ticketTypes.length ? null : "unavailable")],
  ]);

  const { APP_URL } = env();
  const cents = (plan ? zones.flatMap((z) => z.prices) : page.freePrices).flatMap((v) => (v === "unavailable" ? [] : [v ?? 0]));
  const structured = eventJsonLd({
    name: name(page.event.title),
    description: name(page.event.subtitle),
    url: `${APP_URL}${ROUTES.publicPerformance(page.event.slug, p.slug)}`,
    image: page.event.image && `${APP_URL}${previewImage(page.event.image).url}`,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    cancelled: p.sale === "cancelled",
    venue: p.venue,
    organizer: { name: org ? organizationName(org, locale) : "", url: APP_URL },
    offer: canOrder && cents.length > 0 ? { priceCents: Math.min(...cents), soldOut: p.availability === "sold_out" } : null,
  });

  return (
    <div className="space-y-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(structured) }} />
      <header className="space-y-2">
        <BackLink
          href={
            p.timeSlot ? ROUTES.publicCalendar(page.event.slug, zonedParts(p.startsAt, timeZone).day) : ROUTES.publicEvent(page.event.slug)
          }
        >
          {t(p.timeSlot ? "otherTime" : "backToEvent")}
        </BackLink>
        {/* Title and date on one line; on a narrow screen the date goes below, without the dash. */}
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-3xl font-bold text-brand-dark">{name(page.event.title)}</h1>
          <span aria-hidden className="hidden text-lg sm:inline">
            –
          </span>
          <p className="text-lg">
            {format.dateTime(p.startsAt, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone })}
            {" · "}
            {format.dateTime(p.startsAt, { timeStyle: "short", timeZone })}
            {p.timeSlot && p.endsAt && ` – ${format.dateTime(p.endsAt, { timeStyle: "short", timeZone })}`}
          </p>
        </div>
        {/* "Available" is the normal case: only say something when it is not. */}
        {(p.sale !== "open" || p.availability !== "available") && <SaleBadge sale={p.sale} availability={p.availability} />}
      </header>

      {past && <p>{t("cart.cannotOrder")}</p>}

      {p.sale === "open" && !showPrices && <p>{t("noTicketTypes")}</p>}

      {canWait && (
        <WaitingForm
          eventSlug={page.event.slug}
          performanceSlug={p.slug}
          ticketTypes={p.numbered ? null : ticketTypes.filter((tt) => tt.passDates === null)}
          ticketLimit={page.ticketLimit}
          fallback={fallback}
        />
      )}

      {plan && !past && (
        <section aria-label={t("seatingPlan")}>
          <SeatPicker
            eventSlug={page.event.slug}
            performanceSlug={p.slug}
            layout={plan.layout}
            seatStates={plan.states}
            preventSingleSeats={plan.preventSingleSeats}
            locale={locale}
            fallback={fallback}
            title={t("seatingPlanOf", { title: name(page.event.title) })}
            timeZone={timeZone}
            canOrder={canOrder}
            zonePrices={zonePrices}
            seatPrices={seatPrices}
          />
        </section>
      )}

      {!p.numbered && showPrices && (
        <section aria-labelledby="tickets" className="space-y-3">
          <h2 id="tickets" className="text-xl font-semibold">
            {t("places.title")}
          </h2>
          <PlacePicker
            eventSlug={page.event.slug}
            performanceSlug={p.slug}
            ticketTypes={ticketTypes}
            freePlaces={page.freePlaces}
            ticketLimit={page.ticketLimit}
            locale={locale}
            fallback={fallback}
            timeZone={timeZone}
            canOrder={canOrder}
          />
        </section>
      )}

      {showPrices && (
        <section aria-labelledby="prices" className="space-y-3">
          <h2 id="prices" className="text-xl font-semibold">
            {t("prices")}
          </h2>
          <PriceTable
            types={ticketTypes.map((tt, i) => ({
              id: tt.id,
              name: tt.persons > 1 ? `${name(tt.name)} (${t("persons", { count: tt.persons })})` : name(tt.name),
              entry: [
                entryOf(tt),
                tt.early && earlyText(tt.early, zones.length ? null : euros(tt.early.regularCents), format, tEarly, timeZone),
              ]
                .filter(Boolean)
                .join(" · "),
              description: name(tt.description),
              price: price(page.freePrices[i]!),
            }))}
            zones={zones.map((z) => ({ key: z.key, name: name(z.name), color: z.color, prices: z.prices.map(price) }))}
          />
        </section>
      )}

      {!p.numbered && !past && <p className="text-sm text-muted-foreground">{t("freePlaces")}</p>}
    </div>
  );
}
