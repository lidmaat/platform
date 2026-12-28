import { eq } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { isPublicWebsiteUrl } from "@/core/organization";
import { PROVIDER_PREFERENCE, type PaymentProvider } from "@/core/payments";
import { db, type Reader } from "@/db";
import { paymentProviderAccount } from "@/db/schema";
import { env } from "@/env";
import { unsealOrNull } from "@/server/seal";
import { bancontactPay } from "./providers/bancontact-pay";
import { stripeProvider } from "./providers/stripe";
import { testProvider } from "./providers/test";
import type { PaymentProviderModule, ProviderContext } from "./types";

// The providers that exist in the code (design doc 02 §2.10): no loading of outside plugins. Adding one
// (Mollie, ...) is a file in `providers/` and a line here; the order of preference is in
// `PROVIDER_PREFERENCE` (src/core/payments.ts).

const PROVIDERS: Partial<Record<PaymentProvider, PaymentProviderModule>> = {
  stripe: stripeProvider,
  bancontact_pay: bancontactPay,
  test: testProvider,
};

/** What a provider's secret settings are sealed for. */
export const sealPurpose = (provider: PaymentProvider) => `payment-provider:${provider}`;

/** Every provider the organization can connect (the test stand-in is not one of them). */
export const connectableProviders = (): PaymentProviderModule[] =>
  PROVIDER_PREFERENCE.map((id) => PROVIDERS[id]).filter((p): p is PaymentProviderModule => !!p);

/** A provider by its id, when it exists and may run here (the test provider only with TEST_PAYMENTS, never in production). */
export function providerById(id: string): PaymentProviderModule | null {
  const provider = (PROVIDERS as Record<string, PaymentProviderModule | undefined>)[id];
  if (!provider) return null;
  if (provider.id === "test" && !env().TEST_PAYMENTS) return null;
  return provider;
}

export type ConfiguredProvider = { provider: PaymentProviderModule; ctx: ProviderContext };

/**
 * A provider with what it needs to run: the organization's account for it (its settings, secrets
 * unsealed), or null when there is none, it is incomplete, its secrets can no longer be opened (another BETTER_AUTH_SECRET), or `onlyEnabled` and it is switched off. A
 * switched-off account still serves the payments it already has (callbacks, status), so that is the default.
 */
export async function configuredProvider(
  id: string,
  options: { onlyEnabled?: boolean } = {},
  q: Reader = db(),
): Promise<ConfiguredProvider | null> {
  const provider = providerById(id);
  if (!provider) return null;
  if (provider.id === "test") return { provider, ctx: { mode: "test", config: {} } };
  const [account] = await q.select().from(paymentProviderAccount).where(eq(paymentProviderAccount.provider, provider.id));
  if (!account || (options.onlyEnabled && !account.enabled)) return null;
  const secrets = account.credentialsSealed
    ? (unsealOrNull(account.credentialsSealed, sealPurpose(provider.id)) as Record<string, string> | null)
    : {};
  if (!secrets) return null;
  const config = { ...account.settings, ...secrets };
  if (provider.checkConfig(account.mode, config) !== null) return null;
  return { provider, ctx: { mode: account.mode, config } };
}

/**
 * Where new payments go: the first provider that is switched on (in the order of preference), else, outside
 * production, the test stand-in so development and tests work without an account. Null: online payment is not set up.
 */
export async function defaultProvider(q: Reader = db()): Promise<ConfiguredProvider | null> {
  for (const id of PROVIDER_PREFERENCE) {
    const configured = await configuredProvider(id, { onlyEnabled: true }, q);
    if (configured) return configured;
  }
  return configuredProvider("test");
}

/** Refuses an online order whose total is less than the provider takes: it could never be paid. */
export async function refuseTooLittle(q: Reader, totalCents: number): Promise<void> {
  const least = (await defaultProvider(q))?.provider.minAmountCents ?? 0;
  if (totalCents > 0 && totalCents < least) throw new DomainError("amount_too_low", [{ path: "totalCents", message: String(least) }]);
}

/**
 * Where a provider calls back, or null when this instance has no address a provider can reach: no APP_URL, or one
 * that is not a public https address (`http://localhost:3000` while developing). Bancontact refuses a request
 * with such a callback address outright (a 403 page from its load balancer), so none is sent then; use a tunnel
 * with a public https address as APP_URL to receive callbacks while developing.
 */
export const webhookUrl = (provider: PaymentProvider): string | null => {
  const base = env().APP_URL;
  const url = base ? `${base}/api/v1/webhooks/${provider}` : null;
  return url && isPublicWebsiteUrl(url) ? url : null;
};
