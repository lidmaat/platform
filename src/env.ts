import { isIP } from "node:net";
import { z } from "zod";
import { processState } from "@/server/process-state";

/** Who may read /api/v1/openapi.json (API_DOCS). */
const API_DOCS_MODES = ["public", "admin", "off"] as const;
export type ApiDocsMode = (typeof API_DOCS_MODES)[number];

const emptyAsUndefined = (v: unknown) => (v === "" ? undefined : v);

/** One TRUSTED_PROXIES entry: an IP address or a CIDR range. */
function isAddressOrRange(value: string): boolean {
  const [address = "", bits, ...rest] = value.split("/");
  const version = isIP(address);
  if (!version || rest.length > 0) return false;
  if (bits === undefined) return true;
  const n = Number(bits);
  return /^\d+$/.test(bits) && n <= (version === 4 ? 32 : 128);
}

const isHttps = (url: string) => new URL(url).protocol === "https:";

/** localhost or a loopback address: only reachable from this machine. */
function isLoopback(url: string): boolean {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host);
}

/** A range that trusts every address makes X-Forwarded-For fully client-controlled. */
const isCatchAll = (value: string) => /^(0\.0\.0\.0|::)\/0$/.test(value);

// Server-only configuration. Validated once at startup so a bad .env fails loudly.
const schema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: "Must be a postgres:// URL" }),
    // Required in production (see below): mails and the origin check depend on it.
    APP_URL: z.preprocess(emptyAsUndefined, z.url({ protocol: /^https?$/ }).optional()),
    BETTER_AUTH_SECRET: z.string().min(32),
    // Previous BETTER_AUTH_SECRET values (comma-separated), still accepted when reading sealed
    // values and ticket QR signatures made before a rotation; new ones always use the current secret.
    // Only for a routine rotation: a leaked secret must not be listed (README, "After a leak").
    BETTER_AUTH_SECRET_PREVIOUS: z
      .string()
      .default("")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().min(32, "Every previous secret needs at least 32 characters"))),
    // Required in production (see below); in development Mailpit from compose.yaml.
    SMTP_URL: z.preprocess(emptyAsUndefined, z.url({ protocol: /^smtps?$/ }).optional()),
    MAIL_FROM: z.preprocess(emptyAsUndefined, z.string().includes("@").optional()),
    // Protects /setup on a new instance. Empty = the server logs a one-time code instead.
    SETUP_TOKEN: z.preprocess(emptyAsUndefined, z.string().min(16).optional()),
    // Single sign-on from the Lidmaat dashboard (src/modules/auth/sso.ts). Both set = on; empty = off, and nobody can sign in that way.
    // The public Ed25519 key(s), see parsePublicKeys, and the origin of the dashboard (the issuer of the tokens).
    DASHBOARD_PUBLIC_KEY: z.preprocess(emptyAsUndefined, z.string().min(10).optional()),
    DASHBOARD_ORIGIN: z.preprocess(emptyAsUndefined, z.url({ protocol: /^https?$/ }).optional()),
    // Own addresses of this organization next to APP_URL (comma-separated host names, set by the dashboard's provisioner). They are
    // trusted origins for the API and sign-in; links and mails keep using APP_URL.
    EXTRA_DOMAINS: z
      .string()
      .default("")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Not a host name"))),
    // Plain smtp:// to another machine is refused unless it upgrades with STARTTLS (mails carry one-time links). A test mail catcher like
    // Mailpit offers none: for a test installation whose mail never leaves a private network, "true" lets it send in plain text. Never for real mail.
    SMTP_ALLOW_PLAIN: z.preprocess(emptyAsUndefined, z.enum(["true", "false"]).default("false")),
    // /api/v1/openapi.json. Empty = public in development, off in production.
    API_DOCS: z.preprocess(emptyAsUndefined, z.enum(API_DOCS_MODES).optional()),
    // The test payment provider and its screen (/pay/test), where anyone can mark a payment paid.
    // Empty = on in development and tests, off in production; production refuses "on".
    TEST_PAYMENTS: z.preprocess(emptyAsUndefined, z.enum(["on", "off"]).optional()),
    // Reverse proxies whose addresses X-Forwarded-For may contain (IPs or CIDR ranges,
    // comma-separated). Empty = the header is ignored (src/server/http.ts); production requires it.
    TRUSTED_PROXIES: z
      .string()
      .default("")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().refine(isAddressOrRange, "Not an IP address or CIDR range"))),
    WORKER_MODE: z.enum(["inline", "off"]).default("inline"),
    // Uploaded files (src/modules/files/index.ts): a folder, relative to the working directory or
    // absolute. Back it up together with the database.
    STORAGE_DIR: z.preprocess(emptyAsUndefined, z.string().default("storage")),
    // Set by the image build to the release (X.Y.Z); "dev" elsewhere. Shown by /api/v1/health.
    APP_VERSION: z.preprocess(emptyAsUndefined, z.string().max(64).default("dev")),
    // Once an hour, ask whether a newer release exists and tell the administrator (src/modules/updates): GitHub, or the dashboard when hosted.
    UPDATE_CHECK: z.preprocess(emptyAsUndefined, z.enum(["on", "off"]).default("on")),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV !== "production") return;
    if (value.TEST_PAYMENTS === "on") {
      ctx.addIssue({ code: "custom", path: ["TEST_PAYMENTS"], message: "Never in production: anyone could mark an order paid" });
    }
    const required = ["APP_URL", "SMTP_URL", "MAIL_FROM"] as const;
    for (const key of required) {
      if (!value[key]) ctx.addIssue({ code: "custom", path: [key], message: "Required in production" });
    }
    // Over http, session cookies lose Secure, no HSTS is sent and every link in a mail is http.
    // This machine itself (a production build tried out locally, the e2e and load tests) may.
    if (value.APP_URL && !isHttps(value.APP_URL) && !isLoopback(value.APP_URL)) {
      ctx.addIssue({ code: "custom", path: ["APP_URL"], message: "Must be an https:// address in production" });
    }
    // A repeated phrase ("secret-secret-…") passes the length check but has no randomness.
    if (value.BETTER_AUTH_SECRET.startsWith("change-me") || new Set(value.BETTER_AUTH_SECRET).size < 12) {
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_SECRET"],
        message: "A placeholder or too predictable: generate one with `openssl rand -base64 32`",
      });
    }
    if (Boolean(value.DASHBOARD_PUBLIC_KEY) !== Boolean(value.DASHBOARD_ORIGIN)) {
      ctx.addIssue({ code: "custom", path: ["DASHBOARD_ORIGIN"], message: "DASHBOARD_PUBLIC_KEY and DASHBOARD_ORIGIN go together" });
    }
    // Without one, X-Forwarded-For is ignored and every client shares one rate-limit bucket (src/server/http.ts):
    // the first busy sale, or one stranger, would hit the limits for everyone. This machine itself has no proxy.
    if (value.TRUSTED_PROXIES.length === 0 && !(value.APP_URL && isLoopback(value.APP_URL))) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXIES"],
        message: "Required in production: Lidmaat runs behind a reverse proxy, list its address",
      });
    }
    if (value.TRUSTED_PROXIES.some(isCatchAll)) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXIES"],
        message: "Trusting every address lets clients pick their own IP: list only your reverse proxy",
      });
    }
  })
  .transform((value) => {
    // Without a trailing slash, so `${APP_URL}/dashboard` never becomes `//dashboard`.
    const appUrl = (value.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
    return {
      ...value,
      APP_URL: appUrl,
      SMTP_URL: value.SMTP_URL ?? "smtp://localhost:1025",
      SMTP_ALLOW_PLAIN: value.SMTP_ALLOW_PLAIN === "true",
      UPDATE_CHECK: value.UPDATE_CHECK === "on",
      MAIL_FROM: value.MAIL_FROM ?? "Lidmaat <noreply@localhost>",
      TEST_PAYMENTS: (value.TEST_PAYMENTS ?? (value.NODE_ENV === "production" ? "off" : "on")) === "on",
      // Origins whose pages may use the session: the API and Better Auth.
      // The own addresses of the organization (EXTRA_DOMAINS) are added too. Mails and links still use APP_URL.
      // Also the origin of the dashboard when single sign-on is on: its button posts a form to /api/auth/sso/consume.
      TRUSTED_ORIGINS: [
        new URL(appUrl).origin,
        ...value.EXTRA_DOMAINS.map((host) => `https://${host}`),
        ...(value.DASHBOARD_ORIGIN && value.DASHBOARD_PUBLIC_KEY ? [new URL(value.DASHBOARD_ORIGIN).origin] : []),
      ],
      DASHBOARD_ORIGIN: value.DASHBOARD_ORIGIN ? new URL(value.DASHBOARD_ORIGIN).origin : undefined,
    };
  });

export type Env = z.infer<typeof schema>;

/** Validates an environment; throws with every problem listed. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

const state = processState("env", () => ({ env: undefined as Env | undefined }));

export function env(): Env {
  state.env ??= parseEnv(process.env);
  return state.env;
}
