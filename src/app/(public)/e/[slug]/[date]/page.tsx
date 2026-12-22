import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { PlacePicker } from "@/components/public/place-picker";
import { SeatPicker } from "@/components/public/seat-picker";
import { SaleBadge } from "@/components/public/availability";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { findPublicPerformance, type PublicPerformancePage, type ZonePrice } from "@/modules/events";
import { getLocaleSettings } from "@/modules/organization/request";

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
  const [page, locale, { fallback }] = await Promise.all([load(slug, date), getLocale(), getLocaleSettings()]);
  return { title: resolveText(page.event.title, locale, fallback) };
}

export default async function PerformancePage({ params }: PageProps<"/e/[slug]/[date]">) {
  const { slug, date } = await params;
  const page = await load(slug, date);
  const [t, locale, format, { fallback, timeZone }] = await Promise.all([
    getTranslations("public"),
    getLocale(),
    getFormatter(),
    getLocaleSettings(),
  ]);
  const { performance: p, plan, zones, ticketTypes } = page;
  const name = (text: Parameters<typeof resolveText>[0]) => resolveText(text, locale, fallback);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  const price = (value: number | null | "unavailable") =>
    value === "unavailable" ? t("notForSale") : value === null ? t("free") : euros(value);
  const showPrices = ticketTypes.length > 0;
  // Per zone, what the cheapest ticket costs: for the "choose seats for me" dialog on the plan.
  const zonePrices = Object.fromEntries(
    zones.flatMap((z) => {
      const cents = z.prices.filter((v) => v !== "unavailable").map((v) => v ?? 0);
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
    ...zones.map((z) => [z.key, z.prices.find((v) => v !== "unavailable") ?? ("unavailable" as const)]),
    ["", ticketTypes[0] ? ticketTypes[0].priceCents : "unavailable"],
  ]);

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <Link href={ROUTES.publicEvent(page.event.slug)} className="text-sm underline">
          {t("backToEvent")}
        </Link>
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
          </p>
        </div>
        {/* "Available" is the normal case: only say something when it is not. */}
        {(p.sale !== "open" || p.availability !== "available") && <SaleBadge sale={p.sale} availability={p.availability} />}
      </header>

      {plan && (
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
            canOrder={p.sale === "open"}
            zonePrices={zonePrices}
            seatPrices={seatPrices}
          />
        </section>
      )}

      {!plan && page.freePlaces !== null && ticketTypes.length > 0 && (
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
            canOrder={p.sale === "open"}
          />
        </section>
      )}

      {showPrices && (
        <section aria-labelledby="prices" className="space-y-3">
          <h2 id="prices" className="text-xl font-semibold">
            {t("prices")}
          </h2>
          {zones.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th scope="col" className="p-3 font-medium">
                      {t("zone")}
                    </th>
                    {ticketTypes.map((tt) => (
                      <th key={tt.id} scope="col" className="p-3 font-medium">
                        {name(tt.name)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {zones.map((z) => (
                    <tr key={z.key} className="border-b last:border-0">
                      <th scope="row" className="p-3 text-left font-normal">
                        <span
                          className="mr-2 inline-block size-3 rounded-full align-middle"
                          style={{ backgroundColor: z.color }}
                          aria-hidden
                        />
                        {name(z.name)}
                      </th>
                      {z.prices.map((value, i) => (
                        <td key={ticketTypes[i]!.id} className="p-3 tabular-nums">
                          {price(value)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {ticketTypes.map((tt, i) => (
                <li key={tt.id} className="flex justify-between gap-4 p-3 text-sm">
                  <span>
                    {name(tt.name)}
                    {name(tt.description) && <span className="block text-muted-foreground">{name(tt.description)}</span>}
                  </span>
                  <span className="tabular-nums">{price(page.freePrices[i]!)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {page.freePlaces !== null && <p className="text-sm text-muted-foreground">{plan ? t("extraPlaces") : t("freePlaces")}</p>}
    </div>
  );
}
