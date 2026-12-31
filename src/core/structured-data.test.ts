import { describe, expect, it } from "vitest";
import { eventJsonLd, jsonLdScript } from "./structured-data";

const show = {
  name: "Peter Pan",
  description: "Een muzikaal avontuur",
  url: "https://tickets.example.be/e/peter-pan/2027-07-02-2000",
  image: "https://tickets.example.be/media/x/960.webp",
  startsAt: new Date("2027-07-02T18:00:00Z"),
  endsAt: null,
  cancelled: false,
  venue: { name: "Feestzaal", address: { street: "Kerkstraat 1", postalCode: "9000", city: "Gent", country: "BE" } },
  organizer: { name: "De Planken", url: "https://tickets.example.be" },
  offer: { priceCents: 1250, soldOut: false },
};

describe("eventJsonLd", () => {
  it("describes one date with its place and its lowest price", () => {
    expect(eventJsonLd(show)).toEqual({
      "@context": "https://schema.org",
      "@type": "Event",
      name: "Peter Pan",
      description: "Een muzikaal avontuur",
      url: show.url,
      image: [show.image],
      startDate: "2027-07-02T18:00:00.000Z",
      eventStatus: "https://schema.org/EventScheduled",
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      location: {
        "@type": "Place",
        name: "Feestzaal",
        address: {
          "@type": "PostalAddress",
          streetAddress: "Kerkstraat 1",
          postalCode: "9000",
          addressLocality: "Gent",
          addressCountry: "BE",
        },
      },
      organizer: { "@type": "Organization", name: "De Planken", url: "https://tickets.example.be" },
      offers: {
        "@type": "Offer",
        url: show.url,
        price: "12.50",
        priceCurrency: "EUR",
        availability: "https://schema.org/InStock",
      },
    });
  });

  it("says when it is cancelled or sold out, and leaves out what is not known", () => {
    const bare = eventJsonLd({ ...show, description: "", image: null, venue: null, offer: null, cancelled: true });
    expect(bare).toMatchObject({ eventStatus: "https://schema.org/EventCancelled" });
    for (const key of ["description", "image", "location", "offers", "endDate"]) expect(bare).not.toHaveProperty(key);
    expect(eventJsonLd({ ...show, offer: { priceCents: 0, soldOut: true } })).toMatchObject({
      offers: { price: "0.00", availability: "https://schema.org/SoldOut" },
    });
  });
});

describe("jsonLdScript", () => {
  it("cannot end the script it is written in", () => {
    const text = jsonLdScript({ name: "</script><script>alert(1)</script>" });
    expect(text).not.toContain("<");
    expect(JSON.parse(text)).toEqual({ name: "</script><script>alert(1)</script>" });
  });
});
