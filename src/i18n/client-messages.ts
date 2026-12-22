import type { AbstractIntlMessages } from "next-intl";
import { getMessages } from "next-intl/server";

// What the browser gets of the texts (src/app/layout.tsx; /dashboard, /setup and /test get all of them). Every page carries
// its client messages inline and the server serializes them on each request: all of them is ~100 kB, most
// of it for the admin. A buyer's page gets only what client code outside /dashboard uses
// (client-messages.test.ts checks the list); server components read every namespace either way.

/** The namespaces client components outside /dashboard use. */
export const PUBLIC_CLIENT_NAMESPACES = ["common", "errors", "errorPage", "public", "seatMap", "testPayment"] as const;

/** The messages for client components: `only` these namespaces, or all but the server-only mail texts. */
export async function clientMessages(only?: readonly string[]): Promise<AbstractIntlMessages> {
  const all = await getMessages();
  return Object.fromEntries(Object.entries(all).filter(([namespace]) => (only ? only.includes(namespace) : namespace !== "emails")));
}
