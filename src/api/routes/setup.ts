import { OpenAPIHono, z } from "@hono/zod-openapi";
import { PAYMENT_MODES, PAYMENT_PROVIDERS } from "@/core/payments";
import { MAX_NAME_LENGTH, MAX_PASSWORD_LENGTH, MAX_TITLE_LENGTH, MIN_PASSWORD_LENGTH } from "@/core/constants";
import { normalizeEmail } from "@/core/text";
import { requestIp } from "@/modules/audit";
import { DomainError } from "@/core/errors";
import { env } from "@/env";
import { limitKey } from "@/server/http";
import { checkSetupCode, completeSetup, isSetUp, setupAttempts, setupCodeSource } from "@/modules/setup";
import { LocaleSchema, defineRoute, optionalSecurity, safeText } from "../kit";
import { realtimeStatus } from "@/modules/realtime";
import { loadStaffSession } from "@/modules/auth";
import { can } from "@/core/security/permissions";
import { ApiError } from "../problem";
import { databaseReachable, mailStatus, paymentStatus, workerStatus } from "@/server/health";

// First start of an instance (design doc 02 §2.16, §2.20). Used by the /setup page (code in the
// body) and by the management platform (Authorization: Bearer <SETUP_TOKEN>).

const SetupRequestSchema = z
  .object({
    setupCode: z.string().optional().openapi({
      description: "The setup code. Not needed when it is sent as `Authorization: Bearer <code>`.",
      example: "7KQ2-M9XA-4HTR-B3ZP",
    }),
    organization: z.object({
      name: safeText(MAX_TITLE_LENGTH).min(1).openapi({ example: "Toneelschool De Planken vzw" }),
      defaultLocale: LocaleSchema,
      enabledLocales: z
        .array(LocaleSchema)
        .optional()
        .openapi({ description: "Languages for visitors. The default language is always added. Default: all." }),
    }),
    admin: z.object({
      name: safeText(MAX_NAME_LENGTH).min(1).openapi({ example: "An Peeters" }),
      email: z.email().max(254).openapi({ example: "an@deplanken.be" }),
      password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
    }),
    payment: z
      .object({
        provider: z.enum(PAYMENT_PROVIDERS),
        mode: z.enum(PAYMENT_MODES),
        settings: z.record(z.string(), z.string().max(2000)),
      })
      .optional()
      .openapi({
        description:
          "Optional: connect and switch on a payment provider right away, as `PUT /payment-providers/{id}` does later. Without it, online payment is set up in Settings.",
      }),
  })
  .openapi("SetupRequest");

const SetupResultSchema = z
  .object({
    organization: z.object({ name: z.string() }),
    admin: z.object({ id: z.uuid(), email: z.string() }),
  })
  .openapi("SetupResult");

const setupRoute = defineRoute({
  auth: "public",
  // Bearer token, or none (code in the body).
  security: optionalSecurity("SetupToken"),
  tag: "Setup",
  method: "post",
  path: "/setup",
  summary: "Set up a new instance",
  description:
    "Creates the organization and the first admin in one transaction. Only works once. " +
    "The response does not sign anyone in: sign in afterwards via Better Auth (`/api/auth`).",
  body: SetupRequestSchema,
  ok: [201, "Set up", SetupResultSchema],
  errors: [
    "invalid_request",
    "invalid_setup_code",
    "already_set_up",
    "email_taken",
    "too_many_attempts",
    "setup_code_unavailable",
    "payment_provider_not_found",
    "payment_provider_incomplete",
  ],
});

export const setupRoutes = new OpenAPIHono().openapi(setupRoute, async (c) => {
  const body = c.req.valid("json");

  // Safe to tell anyone: an instance that is set up shows that on /setup anyway.
  if (await isSetUp()) throw new DomainError("already_set_up");
  if (!(await setupCodeSource())) {
    throw new DomainError("setup_code_unavailable");
  }
  const ip = limitKey(c.req.raw.headers, env().TRUSTED_PROXIES);
  if (setupAttempts.isBlocked(ip)) {
    throw new DomainError("too_many_attempts");
  }

  const bearer = c.req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const code = bearer ?? body.setupCode;
  if (!code || !(await checkSetupCode(code))) {
    setupAttempts.fail(ip);
    throw new DomainError("invalid_setup_code");
  }

  const { organization, admin } = body;

  const { adminUserId } = await completeSetup({
    organizationName: organization.name,
    defaultLocale: organization.defaultLocale,
    enabledLocales: organization.enabledLocales,
    admin,
    payment: body.payment,
    ip: requestIp(c.req.raw.headers),
  });
  return c.json({ organization: { name: organization.name }, admin: { id: adminUserId, email: normalizeEmail(admin.email) } }, 201);
});

const WorkerSchema = z.enum(["ok", "late"]).openapi({
  description:
    "Background jobs (mail, ending baskets): `late` when the minutely job has not finished in 3 minutes (the worker is down or stuck, or the app has only just started).",
});

const HealthSchema = z
  .object({
    status: z.literal("ok"),
    // The component detail below is only for signed-in staff with `settings.manage`; the internet gets `status` alone.
    version: z
      .string()
      .optional()
      .openapi({ description: "The release this instance runs (X.Y.Z), or `dev` for a build outside a release.", example: "0.4.0" }),
    database: z.literal("ok").optional(),
    // Only informative: live updates are a convenience, the app works without them.
    realtime: z.enum(["ok", "idle", "reconnecting"]).optional().openapi({
      description:
        "Listening for live updates: `idle` until the first page asks for them, `reconnecting` after the connection to the database dropped.",
    }),
    // Informative here too: the web pages work without the worker. GET /health/worker fails on it.
    worker: WorkerSchema.optional(),
  })
  .openapi("Health");

const healthRoute = defineRoute({
  auth: "public",
  tag: "System",
  method: "get",
  path: "/health",
  summary: "Health check",
  description:
    "For load balancers and the container's healthcheck: is this web process up and does it reach the database. 503 while it shuts down. " +
    "The internet gets only `status`; the component detail (version, realtime, worker) is for signed-in staff with `settings.manage`.",
  ok: [200, "Up and running", HealthSchema],
  errors: ["database_unavailable", "shutting_down"],
});

const workerHealthRoute = defineRoute({
  auth: "public",
  tag: "System",
  method: "get",
  path: "/health/worker",
  summary: "Background jobs check",
  description:
    "For monitoring (not for the container's healthcheck): 503 when the background jobs have not run for a while, also when they run in a separate worker container, or when a mail has been waiting for 15 minutes (SMTP down or refusing). " +
    "Anonymous callers only get `worker: ok`; the counters below are for a signed-in staff member with `settings.manage`.",
  ok: [
    200,
    "Running",
    z
      .object({
        worker: z.literal("ok"),
        lastRunAt: z.iso.datetime().optional(),
        mail: z.literal("ok").optional(),
        oldestQueuedMailAt: z.iso
          .datetime()
          .nullable()
          .optional()
          .openapi({ description: "The oldest mail still waiting to go out, if any." }),
        failedMailsLastDay: z
          .int()
          .optional()
          .openapi({ description: "Mails that gave up in the last 24 hours (sent again by hand from the order)." }),
        paymentsNeedingAttention: z
          .int()
          .optional()
          .openapi({ description: "Payments that came in but could not confirm their order (a person decides)." }),
        failedWebhooksLastDay: z
          .int()
          .optional()
          .openapi({ description: "Payment provider messages that could not be processed in the last 24 hours (the provider retries)." }),
      })
      .openapi("WorkerHealth"),
  ],
  errors: ["worker_late", "mail_late", "shutting_down"],
});

export const healthRoutes = new OpenAPIHono()
  .openapi(healthRoute, async (c) => {
    if (!(await databaseReachable())) throw new ApiError(503, "database_unavailable", "The database is not reachable.");
    // The internet learns only that the instance is up; the component detail is for staff who run it.
    const session = await loadStaffSession(c.req.raw.headers);
    if (!session?.role || !can(session.role, "settings.manage")) return c.json({ status: "ok" as const }, 200);
    const { worker } = await workerStatus();
    return c.json({ status: "ok" as const, version: env().APP_VERSION, database: "ok" as const, realtime: realtimeStatus(), worker }, 200);
  })
  .openapi(workerHealthRoute, async (c) => {
    const { worker, lastRunAt } = await workerStatus();
    if (worker !== "ok" || !lastRunAt) throw new DomainError("worker_late");
    const { mail, oldestQueuedAt, failedLastDay } = await mailStatus();
    if (mail !== "ok") throw new DomainError("mail_late");
    // The counters tell an outsider when an instance is struggling: only for staff who run the installation.
    const session = await loadStaffSession(c.req.raw.headers);
    if (!session?.role || !can(session.role, "settings.manage")) return c.json({ worker }, 200);
    return c.json(
      {
        worker,
        lastRunAt: lastRunAt.toISOString(),
        mail,
        oldestQueuedMailAt: oldestQueuedAt?.toISOString() ?? null,
        failedMailsLastDay: failedLastDay,
        ...(await paymentStatus()),
      },
      200,
    );
  });
