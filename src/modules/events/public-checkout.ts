import { type ZonePrices } from "@/core/events";
import { type LocalizedText } from "@/core/text";
import { detail } from "./events";
import { visibleEventRow } from "./public";

// What the checkout page needs of an event (design doc 05 §3, step 5): the ticket types a buyer can
// choose, with their prices per zone, so every seat can offer the types that sell there.

export type CheckoutTicketType = {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number | null;
  zonePrices: ZonePrices;
  minPerOrder: number | null;
  maxPerOrder: number | null;
};

export type CheckoutPage = { event: { slug: string; title: LocalizedText }; ticketTypes: CheckoutTicketType[] };

/** The event by its slug (an earlier slug gives `{ redirect }`); null when it is unknown or not for sale. */
export async function findCheckoutPage(slug: string): Promise<CheckoutPage | { redirect: string } | null> {
  const row = await visibleEventRow(slug);
  if (!row) return null;
  if ("redirect" in row) return { redirect: row.redirect };
  const full = await detail(row);
  return {
    event: { slug: row.slug, title: row.title },
    ticketTypes: full.ticketTypes
      .filter((t) => t.visibility === "public")
      .map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        priceCents: t.priceCents,
        zonePrices: t.zonePrices,
        minPerOrder: t.minPerOrder,
        maxPerOrder: t.maxPerOrder,
      })),
  };
}
