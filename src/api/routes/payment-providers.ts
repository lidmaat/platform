import { OpenAPIHono, z } from "@hono/zod-openapi";
import { PAYMENT_MODES, PAYMENT_PROVIDERS } from "@/core/payments";
import { listProviders, saveProvider } from "@/modules/payments";
import { actorOf, defineRoute, orNull } from "../kit";

// How the organization is connected to its payment providers (design doc 02 §2.10), in /dashboard/settings.
// Secret settings (API keys) are only ever written, never read back.

const SettingSchema = z
  .object({
    key: z.string().openapi({ example: "apiKey" }),
    secret: z.boolean().openapi({ description: "Sealed on the server and never shown again; can only be replaced." }),
    set: z.boolean().openapi({ description: "Has a value." }),
    value: orNull(z.string()).openapi({ description: "The value; always null for a secret." }),
  })
  .openapi("PaymentProviderSetting");

const ProblemSchema = z
  .object({
    setting: z.string().openapi({ description: "The setting that is the problem." }),
    reason: z
      .enum(["missing", "invalid", "wrong_mode"])
      .openapi({ description: "`missing`: not filled in; `invalid`: not well-formed; `wrong_mode`: not for this `mode`." }),
  })
  .openapi("PaymentProviderProblem");

const ProviderSchema = z
  .object({
    id: z.enum(PAYMENT_PROVIDERS),
    mode: z.enum(PAYMENT_MODES).openapi({ description: "`test` talks to the provider's test environment, `live` to the real one." }),
    enabled: z.boolean().openapi({ description: "New payments go to this provider." }),
    complete: z.boolean().openapi({ description: "Every setting is filled in and well-formed for this mode." }),
    problem: orNull(ProblemSchema).openapi({
      description: "What is wrong with the settings when they are not complete; null when they are.",
    }),
    callbackUrl: orNull(z.string()).openapi({
      description: "The address to give the provider for its callbacks; null when `APP_URL` is not set.",
    }),
    settings: z.array(SettingSchema),
  })
  .openapi("PaymentProvider");

const listRoute = defineRoute({
  perm: "settings.manage",
  tag: "Payments",
  method: "get",
  path: "/payment-providers",
  summary: "Payment providers",
  description: "The providers that can be connected, with how this organization is connected to each. Secrets are never included.",
  ok: [200, "The providers", z.object({ providers: z.array(ProviderSchema) }).openapi("PaymentProviders")],
});

const saveRoute = defineRoute({
  perm: "settings.manage",
  tag: "Payments",
  method: "put",
  path: "/payment-providers/{id}",
  summary: "Connect a payment provider",
  description:
    "Saves mode, whether it is switched on and its settings. A secret that is empty or left out keeps what is set; `null` empties a setting. " +
    "Switching on needs every setting. Switching between `test` and `live` is refused while the provider still has a payment that is open, pending or needs attention.",
  params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" }, example: "bancontact_pay" }) }),
  body: z
    .object({
      mode: z.enum(PAYMENT_MODES),
      enabled: z.boolean(),
      settings: z.record(z.string(), z.string().max(2000).nullable()),
    })
    .openapi("SavePaymentProvider"),
  ok: [200, "The provider as it is now", ProviderSchema],
  errors: ["invalid_request", "payment_provider_not_found", "payment_provider_incomplete", "payment_provider_in_use"],
});

export const paymentProviderRoutes = new OpenAPIHono()
  .openapi(listRoute, async (c) => c.json({ providers: await listProviders() }, 200))
  .openapi(saveRoute, async (c) => c.json(await saveProvider(c.req.valid("param").id, c.req.valid("json"), actorOf(c)), 200));
