import type { Address } from "./address";

// What search engines read about one date of an event (schema.org/Event, as JSON-LD): so it can show up with its
// date, place and price in the results.

export function eventJsonLd(e: {
  name: string;
  description: string;
  url: string;
  image: string | null;
  startsAt: Date;
  endsAt: Date | null;
  cancelled: boolean;
  venue: { name: string; address: Address | null } | null;
  organizer: { name: string; url: string };
  /** The lowest price; null when there is nothing to order now. */
  offer: { priceCents: number; soldOut: boolean } | null;
}): Record<string, unknown> {
  const address = e.venue?.address;
  return {
    "@context": "https://schema.org",
    "@type": "Event",
    name: e.name,
    ...(e.description && { description: e.description }),
    url: e.url,
    ...(e.image && { image: [e.image] }),
    startDate: e.startsAt.toISOString(),
    ...(e.endsAt && { endDate: e.endsAt.toISOString() }),
    eventStatus: `https://schema.org/${e.cancelled ? "EventCancelled" : "EventScheduled"}`,
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    ...(e.venue && {
      location: {
        "@type": "Place",
        name: e.venue.name,
        ...(address && {
          address: {
            "@type": "PostalAddress",
            streetAddress: address.street,
            postalCode: address.postalCode,
            addressLocality: address.city,
            addressCountry: address.country,
          },
        }),
      },
    }),
    organizer: { "@type": "Organization", ...e.organizer },
    ...(e.offer && {
      offers: {
        "@type": "Offer",
        url: e.url,
        price: (e.offer.priceCents / 100).toFixed(2),
        priceCurrency: "EUR",
        availability: `https://schema.org/${e.offer.soldOut ? "SoldOut" : "InStock"}`,
      },
    }),
  };
}

/** The text inside `<script type="application/ld+json">`. No `<` in it, so text of the organization cannot end the script. */
export const jsonLdScript = (data: Record<string, unknown>): string => JSON.stringify(data).replace(/</g, "\\u003c");
