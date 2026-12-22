import type { OrganizationAddress } from "./organization";

// Postal addresses (organization, venues): shown on one line, and as a route link.

export type Address = OrganizationAddress;

/** "Kerkstraat 1, 9000 Gent", with the country only outside Belgium. */
export function formatAddress(address: Address, homeCountry: string = DEFAULT_COUNTRY): string {
  const place = [address.postalCode, address.city].filter(Boolean).join(" ");
  const country = address.country && address.country !== homeCountry ? address.country : "";
  return [address.street, place, country].filter(Boolean).join(", ");
}

/**
 * A link that opens the address on OpenStreetMap, where visitors can plan a route. A plain
 * link: no map is embedded, so no third-party scripts on our pages.
 */
export function routeUrl(address: Address): string {
  const query = [address.street, [address.postalCode, address.city].filter(Boolean).join(" "), address.country].filter(Boolean).join(", ");
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}`;
}

/** Countries to choose from in address forms (Belgium and its neighbours); the API accepts these. */
export const ADDRESS_COUNTRIES = ["BE", "NL", "LU", "FR", "DE"] as const;

/** Where a new address is, until someone says otherwise: the organizations are Belgian. */
export const DEFAULT_COUNTRY = "BE";
