import { and, eq, or, sql } from "drizzle-orm";
import { type Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { type PaymentMode, type PaymentProvider } from "@/core/payments";
import { db } from "@/db";
import { payment, paymentProviderAccount } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { seal, unsealOrNull } from "@/server/seal";
import { alertAdmins } from "@/modules/staff/alerts";
import { connectableProviders, sealPurpose, webhookUrl } from "./registry";
import type { ConfigProblem } from "./types";

// How the organization is connected to its payment providers (design doc 03 §payment_provider_account,
// design doc 02 §2.10). Secrets (API keys) go in sealed and never come out: a screen only learns whether
// one is set, and can replace it.

export type ProviderSettingView = { key: string; secret: boolean; set: boolean; /** Not for secrets. */ value: string | null };

export type ProviderView = {
  id: PaymentProvider;
  mode: PaymentMode;
  /** New payments go here. */
  enabled: boolean;
  /** All its settings are filled in and well-formed for this mode. */
  complete: boolean;
  /** What is wrong with the settings when they are not complete; null when they are. */
  problem: ConfigProblem | null;
  /** What to tell the provider as the address to call back; null when the instance does not know its own address. */
  callbackUrl: string | null;
  settings: ProviderSettingView[];
};

export type ProviderInput = {
  mode: PaymentMode;
  enabled: boolean;
  /** A new value; for a secret, empty or left out keeps what is set. `null` empties a setting. */
  settings: Readonly<Record<string, string | null | undefined>>;
};

const sealed = (row: typeof paymentProviderAccount.$inferSelect | undefined, provider: PaymentProvider) =>
  // Unreadable after a new BETTER_AUTH_SECRET (logged): shown as not filled in, so the keys can be entered again.
  row?.credentialsSealed ? ((unsealOrNull(row.credentialsSealed, sealPurpose(provider)) as Record<string, string> | null) ?? {}) : {};

/** Every provider that can be connected, with the account the organization has for it (or none yet). */
export async function listProviders(): Promise<ProviderView[]> {
  const rows = await db().select().from(paymentProviderAccount);
  return connectableProviders().map((provider) => {
    const row = rows.find((r) => r.provider === provider.id);
    const secrets = sealed(row, provider.id);
    const config = { ...row?.settings, ...secrets };
    const mode = row?.mode ?? "test";
    const problem = provider.checkConfig(mode, config);
    return {
      id: provider.id,
      mode,
      enabled: row?.enabled ?? false,
      complete: problem === null,
      problem,
      callbackUrl: webhookUrl(provider.id),
      settings: provider.settings.map((s) => ({
        key: s.key,
        secret: s.secret,
        set: !!config[s.key],
        value: s.secret ? null : (config[s.key] ?? null),
      })),
    };
  });
}

/** Saves the account for a provider. Switching on needs every setting; the change is in the audit trail (secrets redacted). */
export async function saveProvider(id: string, input: ProviderInput, actor: Actor): Promise<ProviderView> {
  const provider = connectableProviders().find((p) => p.id === id);
  if (!provider) throw new DomainError("payment_provider_not_found");
  const known = new Set(provider.settings.map((s) => s.key));
  const unknown = Object.keys(input.settings).filter((key) => !known.has(key));
  if (unknown.length > 0)
    throw new DomainError(
      "invalid_request",
      unknown.map((key) => ({ path: `settings.${key}`, message: "unknown setting" })),
    );

  await db().transaction(async (tx) => {
    await tx.insert(paymentProviderAccount).values({ provider: provider.id }).onConflictDoNothing();
    const [row] = await tx.select().from(paymentProviderAccount).where(eq(paymentProviderAccount.provider, provider.id)).for("update");
    const before = { ...row!.settings, ...sealed(row, provider.id) };

    // Switching between test and live is refused while the provider still has a payment that is open or
    // pending, or that needs a person to settle it: those belong to the old environment. A new key for the
    // same mode is always fine.
    if (input.mode !== row!.mode) {
      const [busy] = await tx
        .select({ id: payment.id })
        .from(payment)
        .where(
          and(
            eq(payment.provider, provider.id),
            or(sql`${payment.status} in ('open', 'pending')`, sql`${payment.providerData}->>'needsAttention' = 'true'`),
          ),
        )
        .limit(1);
      if (busy) throw new DomainError("payment_provider_in_use");
    }

    const plain: Record<string, string> = { ...row!.settings };
    const secrets: Record<string, string> = { ...sealed(row, provider.id) };
    for (const setting of provider.settings) {
      const value = input.settings[setting.key];
      const target = setting.secret ? secrets : plain;
      if (value === null) delete target[setting.key];
      else if (typeof value === "string" && value.trim()) target[setting.key] = value.trim();
      else if (typeof value === "string" && !setting.secret) delete target[setting.key];
    }
    const config = { ...plain, ...secrets };
    const problem = provider.checkConfig(input.mode, config);
    if (input.enabled && problem !== null)
      throw new DomainError("payment_provider_incomplete", [{ path: `settings.${problem.setting}`, message: problem.reason }]);

    await tx
      .update(paymentProviderAccount)
      .set({
        mode: input.mode,
        enabled: input.enabled,
        settings: plain,
        credentialsSealed: Object.keys(secrets).length > 0 ? seal(secrets, sealPurpose(provider.id)) : null,
      })
      .where(eq(paymentProviderAccount.provider, provider.id));
    // Secrets never go into the audit trail, whatever their name: they are written down as REDACTED, and
    // `changedSecrets` says which of them actually changed (two equal REDACTED values would hide that).
    const secretKeys = new Set(provider.settings.filter((s) => s.secret).map((s) => s.key));
    const redacted = (values: Record<string, string>) =>
      Object.fromEntries(Object.entries(values).map(([key, value]) => [key, secretKeys.has(key) ? "REDACTED" : value]));
    const changedSecrets = [...secretKeys].filter((key) => (before[key] ?? null) !== (config[key] ?? null));
    await recordChange(tx, actor, {
      action: "payment_provider.update",
      entity: { type: "payment_provider", id: row!.id, label: provider.id },
      before: { mode: row!.mode, enabled: row!.enabled, ...redacted(before) },
      after: { mode: input.mode, enabled: input.enabled, ...redacted(config) },
      extra: changedSecrets.length > 0 ? { changedSecrets: { to: changedSecrets } } : {},
    });
    // Where the money goes: the other admins hear about new keys, switching test and live, and switching it on or off.
    if (changedSecrets.length > 0 || input.mode !== row!.mode || input.enabled !== row!.enabled) {
      await alertAdmins(tx, actor, "paymentProvider", provider.id);
    }
  });
  return (await listProviders()).find((p) => p.id === provider.id)!;
}
