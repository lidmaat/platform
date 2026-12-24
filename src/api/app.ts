import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context, Env, Hono, MiddlewareHandler, Schema } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { loadStaffSession } from "@/modules/auth";
import { can, SESSION_COOKIE } from "@/core/security/permissions";
import { type ApiDocsMode, env } from "@/env";
import { logger } from "@/server/logger";
import { isClosing, trackRequest } from "@/server/drain";
import { MAX_UPLOAD_BYTES } from "@/core/files";
import {
  accessLog,
  API_LIMIT,
  LARGE_BODY_PATHS,
  limitBody,
  limitPerIp,
  MAX_LAYOUT_BODY_BYTES,
  requireSameOrigin,
  requireStaff,
} from "./middleware";
import { DomainError, type ErrorCode } from "@/core/errors";
import { documentNonJsonRoutes } from "./documented-routes";
import { fileErrorPage, isFileVisit } from "./file-error-page";
import { ApiError, domainApiError, problem } from "./problem";
import { auditRoutes } from "./routes/audit";
import { boxOfficeRoutes, ordersRoutes } from "./routes/orders";
import { cartRoutes } from "./routes/cart";
import { checkoutRoutes } from "./routes/checkout";
import { paymentProviderRoutes } from "./routes/payment-providers";
import { paymentRoutes, webhookRoutes } from "./routes/payments";
import { ticketRoutes } from "./routes/tickets";
import { scanRoutes } from "./routes/scan";
import { eventsRoutes } from "./routes/events";
import { performanceSeatsRoutes } from "./routes/performance-seats";
import { ticketTypesRoutes } from "./routes/ticket-types";
import { filesRoutes, mailRoutes, settingsRoutes } from "./routes/settings";
import { exportRoutes } from "./routes/exports";
import { extrasRoutes } from "./routes/extras";
import { nameCardRoutes } from "./routes/name-cards";
import { roleRoutes } from "./routes/roles";
import { healthRoutes, setupRoutes } from "./routes/setup";
import { meRoutes, staffRoutes } from "./routes/staff";
import { publicRoutes } from "./routes/public";
import { realtimeRoutes } from "./routes/realtime";
import { usageRoutes } from "./routes/usage";
import { waitingListRoutes, waitingListStaffRoutes } from "./routes/waiting-list";
import { seasonsRoutes } from "./routes/seasons";
import { discountsRoutes } from "./routes/discounts";
import { subscriptionsRoutes } from "./routes/subscriptions";
import { seatingPlansRoutes, venuesRoutes } from "./routes/venues";

// The public HTTP API (design doc 02 §2.20). Mounted by
// src/app/api/v1/[[...route]]/route.ts; routes stay thin and call plain functions.

const API_BASE = "/api/v1";

const MAX_BODY_BYTES = 100 * 1024;
// The file plus the multipart framing around it.
const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;
const UPLOAD_PATH = `${API_BASE}/files`;

/** Shared by /openapi.json and `pnpm api:export`. */
export const OPENAPI_CONFIG = {
  openapi: "3.1.0",
  info: {
    title: "Lidmaat API",
    version: "1",
    description:
      "The API of one Lidmaat instance; the pages use it too. Signing in gives the session cookie; errors are RFC 9457 " +
      "(application/problem+json) with a stable `code` and a `requestId`. Guide: the API section of the README.",
  },
} as const;

// No echo of the requested path: it is attacker-chosen text.
const routeNotFound = (c: Context) => problem(c, new ApiError(404, "not_found", "No such route."));

/** Stable codes for errors Hono or its middleware throw as HTTPException. */
const HTTP_ERROR_CODES: Partial<Record<number, ErrorCode>> = {
  400: "invalid_request",
  401: "not_signed_in",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  413: "payload_too_large",
  415: "unsupported_media_type",
};

/** API_DOCS, or the default: public in development, off in production. */
export function apiDocsMode(): ApiDocsMode {
  const { API_DOCS, NODE_ENV } = env();
  return API_DOCS ?? (NODE_ENV === "production" ? "off" : "public");
}

// SQLSTATEs that mean the database is unreachable or restarting (class 08 "connection exception",
// plus too-many-connections and the shutdown codes), and the pg pool's connect-timeout message.
// The driver's error sits in `cause` (src/db/index.ts pgError). 503, not 500: the instance is sick,
// not the request, and a load balancer may treat them differently.
const PG_CONNECTION_LOST = /^(08[0-9A-Z]{3}|53300|57P0[123])$/;
const dbCause = (err: Error) => (err as { cause?: { code?: string; message?: string } }).cause;
const isDbUnavailable = (err: Error): boolean => {
  const cause = dbCause(err);
  if (!cause) return false;
  return PG_CONNECTION_LOST.test(cause.code ?? "") || /timeout exceeded when trying to connect/.test(cause.message ?? "");
};

// Text Postgres cannot hold: a NUL character in a text value (22021) or in jsonb (22P05). The sender's mistake, not ours.
const PG_BAD_TEXT = /^(22021|22P05)$/;

/** The answers for everything that goes wrong: shared with the tests of middleware. */
export function handleErrors<E extends Env, S extends Schema, B extends string>(app: Hono<E, S, B>) {
  const asApiError = (err: Error, c: Context): ApiError => {
    if (err instanceof ApiError) return err;
    if (err instanceof DomainError) return domainApiError(err);
    // Hono's own text is for people debugging the framework, and may hold what the client sent.
    if (err instanceof HTTPException && err.status < 500) return new ApiError(err.status, HTTP_ERROR_CODES[err.status] ?? "http_error");
    if (PG_BAD_TEXT.test(dbCause(err)?.code ?? "")) return new ApiError(400, "invalid_request");
    logger.error({ err, requestId: c.get("requestId"), method: c.req.method, route: routePath(c) }, "unhandled API error");
    if (isDbUnavailable(err)) return new ApiError(503, "database_unavailable");
    return new ApiError(500, "internal_error");
  };
  app.onError((err, c) => {
    const error = asApiError(err, c);
    // A person who opened a file link (tickets PDF, name cards) gets a page in their language, not JSON.
    return isFileVisit(c) ? fileErrorPage(c, error) : problem(c, error);
  });
  app.notFound(routeNotFound);
}

export function createApi(options: { docs?: () => ApiDocsMode } = {}) {
  const docsMode = options.docs ?? apiDocsMode;
  const api = new OpenAPIHono({
    // Invalid input (body, query, params) → 400 with one entry per field.
    defaultHook: (result) => {
      if (!result.success) {
        const errors = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
        const detail = errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join("; ");
        throw new ApiError(400, "invalid_request", detail, errors);
      }
    },
  }).basePath(API_BASE);

  handleErrors(api);

  api.use("*", accessLog);

  // Shutting down (src/server/drain.ts): what is under way finishes, what comes in now is turned away.
  api.use("*", async (c, next) => {
    if (isClosing()) {
      c.header("Retry-After", "5");
      throw new DomainError("shutting_down");
    }
    const done = trackRequest();
    try {
      await next();
    } finally {
      done();
    }
  });

  // Answers hold personal data (names, addresses, roles): not for a shared cache or the back
  // button of a box-office PC. Not for what is public, and not where a route chose its own.
  api.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control") && c.req.path !== `${API_BASE}/health` && c.req.path !== `${API_BASE}/openapi.json`) {
      c.res.headers.set("Cache-Control", "no-store");
    }
  });
  api.use("*", requireSameOrigin);
  // Every request counts, except a payment provider's callbacks: they come in bursts from a few addresses during a
  // sale, and refusing them only delays confirmations. Their route counts the refused ones itself.
  const perClient = limitPerIp("all", API_LIMIT, { inTests: false });
  api.use("*", (c, next) => (c.req.path.startsWith(`${API_BASE}/webhooks/`) ? next() : perClient(c, next)));
  // Every request body of the API is small JSON, except an upload.
  const jsonLimit = limitBody(MAX_BODY_BYTES, () => {
    throw new ApiError(413, "payload_too_large", `The request body is larger than ${MAX_BODY_BYTES / 1024} KB.`);
  });
  const uploadLimit = limitBody(MAX_UPLOAD_BODY_BYTES, () => {
    throw new ApiError(413, "payload_too_large", `Files can be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  });
  const layoutLimit = limitBody(MAX_LAYOUT_BODY_BYTES, () => {
    throw new ApiError(413, "payload_too_large", `A seating plan can be at most ${MAX_LAYOUT_BODY_BYTES / 1024 / 1024} MB.`);
  });
  // Large bodies only from staff: without a session the answer is 401 before anything is
  // read. (A body without Content-Length is read into memory to measure it.)
  const signedIn = requireStaff();
  const staffOnly =
    (limit: MiddlewareHandler): MiddlewareHandler =>
    (c, next) =>
      signedIn(c as never, async () => {
        await limit(c, next);
      });
  const uploads = staffOnly(uploadLimit);
  const layouts = staffOnly(layoutLimit);
  api.use("*", (c, next) => {
    if (c.req.method === "POST" && c.req.path === UPLOAD_PATH) return uploads(c, next);
    if (LARGE_BODY_PATHS.some((p) => p.test(c.req.path))) return layouts(c, next);
    return jsonLimit(c, next);
  });

  api.route("/", healthRoutes);
  api.route("/", setupRoutes);
  api.route("/", meRoutes);
  api.route("/", mailRoutes);
  api.route("/", staffRoutes);
  api.route("/", roleRoutes);
  api.route("/", settingsRoutes);
  api.route("/", filesRoutes);
  api.route("/", auditRoutes);
  api.route("/", ordersRoutes);
  api.route("/", boxOfficeRoutes);
  api.route("/", exportRoutes);
  api.route("/", venuesRoutes);
  api.route("/", seatingPlansRoutes);
  api.route("/", seasonsRoutes);
  api.route("/", subscriptionsRoutes);
  api.route("/", discountsRoutes);
  api.route("/", eventsRoutes);
  api.route("/", nameCardRoutes);
  api.route("/", ticketTypesRoutes);
  api.route("/", extrasRoutes);
  api.route("/", performanceSeatsRoutes);
  api.route("/", cartRoutes);
  api.route("/", checkoutRoutes);
  api.route("/", waitingListRoutes);
  api.route("/", waitingListStaffRoutes);
  api.route("/", paymentRoutes);
  api.route("/", paymentProviderRoutes);
  api.route("/", webhookRoutes);
  api.route("/", ticketRoutes);
  api.route("/", scanRoutes);
  api.route("/", publicRoutes);
  api.route("/", realtimeRoutes);
  api.route("/", usageRoutes);

  documentNonJsonRoutes(api);

  api.openAPIRegistry.registerComponent("securitySchemes", "SetupToken", {
    type: "http",
    scheme: "bearer",
    description: "SETUP_TOKEN of the instance, or the one-time setup code from the server log.",
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "DashboardToken", {
    type: "http",
    scheme: "bearer",
    description: "A short-lived token signed by the hosted dashboard (only for GET /usage).",
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "Session", {
    type: "apiKey",
    in: "cookie",
    name: SESSION_COOKIE,
    description: "Session cookie from signing in (`__Secure-` prefix in production).",
  });

  // The OpenAPI document of this instance. Read per request (not when the app is built), so
  // importing the API needs no environment. "admin" = only staff with the permission
  // api.docs. Everyone else gets the same answer as a route that does not exist. The
  // readable reference is not served by the app: it is hosted apart, from
  // docs/api/openapi.v1.json, so the app ships no third-party UI code.
  const docsGate = createMiddleware(async (c, next) => {
    const mode = docsMode();
    if (mode === "public") return next();
    if (mode === "admin") {
      const session = await loadStaffSession(c.req.raw.headers);
      if (session?.role && can(session.role, "api.docs")) return next();
    }
    return routeNotFound(c);
  });
  api.use("/openapi.json", docsGate);
  api.doc31("/openapi.json", OPENAPI_CONFIG);

  return api;
}
