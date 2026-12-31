import { createMiddleware } from "hono/factory";
import { routePath } from "hono/route";
import { type LoadedSession, loadStaffSession, type StaffSession } from "@/modules/auth";
import { can, type Permission } from "@/core/security/permissions";
import { CART_COOKIE } from "@/core/orders";
import { ApiError } from "./problem";
import { DomainError } from "@/core/errors";
import { createHoldTracker, createRateLimiter } from "@/core/security/throttle";
import { env } from "@/env";
import { limitKey } from "@/server/http";
import { processState } from "@/server/process-state";
import { logger } from "@/server/logger";

// Middleware of /api/v1: staff access, same origin, request limits, body size, access log.

// --- Staff access

export type StaffEnv = { Variables: { staff: StaffSession } };

/**
 * Route middleware: requires a signed-in staff member, optionally with a permission
 * (src/core/security/permissions.ts). The session is available as `c.get("staff")`.
 *
 *   createRoute({ middleware: [requireStaff("events.manage")] as const, security: sessionSecurity, ... })
 */
export function requireStaff(permission?: Permission) {
  return createMiddleware<StaffEnv>(async (c, next) => {
    // Already loaded for this request (src/api/app.ts checks it before reading large bodies).
    const session = c.get("staff") ?? (await loadStaffSession(c.req.raw.headers));
    if (!session) throw new ApiError(401, "not_signed_in", "Sign in first.");
    if (!session.role) throw new ApiError(403, "not_staff", "This account has no access to the admin.");
    if (permission && !can(session.role, permission)) {
      throw new ApiError(403, "missing_permission", `Requires the permission "${permission}".`);
    }
    c.set("staff", { ...session, role: session.role });
    await next();
  });
}

export type UserEnv = { Variables: { user: LoadedSession } };

/**
 * Route middleware: requires a signed-in user, staff or not (your own account in the dashboard,
 * design doc 14 §4). The session is available as `c.get("user")`; its role may be null.
 */
export function requireUser() {
  return createMiddleware<UserEnv>(async (c, next) => {
    const session = await loadStaffSession(c.req.raw.headers);
    if (!session) throw new ApiError(401, "not_signed_in", "Sign in first.");
    c.set("user", session);
    await next();
  });
}

/** OpenAPI: the route needs the session cookie (security scheme registered in app.ts). */
export const sessionSecurity = [{ Session: [] }];

const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];

/** Better Auth's cookies (session, 2FA, trusted device; with or without the __Secure- prefix) and the basket cookie. */
const SESSION_COOKIES = new RegExp(`(^|;\\s*)((__Secure-)?better-auth\\.|${CART_COOKIE.replaceAll(".", "\\.")}=)`);
const hasSessionCookie = (cookie: string | undefined) => SESSION_COOKIES.test(cookie ?? "");

/**
 * CSRF protection for cookie sessions: a request that changes something and carries
 * the session's cookies must come from one of our own origins. Requests without them (the
 * management platform with a Bearer token, scripts, a visitor with only a language cookie)
 * are not affected: there is no session to abuse.
 */
export const requireSameOrigin = createMiddleware(async (c, next) => {
  if (SAFE_METHODS.includes(c.req.method) || !hasSessionCookie(c.req.header("cookie"))) return next();

  const origin = c.req.header("origin");
  // Browsers also say where a request comes from; another site is refused even if it got
  // an allowed Origin through somehow.
  const crossSite = c.req.header("sec-fetch-site") === "cross-site";
  if (!origin || !env().TRUSTED_ORIGINS.includes(origin) || crossSite) {
    throw new ApiError(403, "origin_not_allowed", "Cross-origin request with cookies refused.");
  }
  return next();
});

// --- Request limits
//
// Request limits for /api/v1. In memory, per process, like the
// other limiters (design doc 02 §2.13). Better Auth limits /api/auth itself; /setup and the
// realtime streams have their own.

type Limit = { limit: number; windowMs: number };
const MINUTE = 60 * 1000;

/** Every request of one client IP: far above what a person clicking around sends. */
export const API_LIMIT: Limit = { limit: 600, windowMs: MINUTE };
/** Requests without a session that do expensive work (hashing a password) or look up a token. */
export const PUBLIC_LIMITS = {
  acceptInvite: { limit: 10, windowMs: 15 * MINUTE },
  findInvite: { limit: 60, windowMs: MINUTE },
  // The basket: looking at it is cheap, holding seats takes locks, so far fewer.
  cartRead: { limit: 120, windowMs: MINUTE },
  cartWrite: { limit: 60, windowMs: MINUTE },
  checkout: { limit: 10, windowMs: MINUTE },
  // Each one mails an address somebody typed.
  waitingListJoin: { limit: 10, windowMs: 10 * MINUTE },
  lostTickets: { limit: 10, windowMs: 10 * MINUTE },
  // Discount codes that do not exist, so nobody finds one by trying.
  wrongDiscountCode: { limit: 20, windowMs: 10 * MINUTE },
  paymentStart: { limit: 20, windowMs: MINUTE },
  // Asking the provider again about an open payment (a missed webhook): once per page view is the norm.
  paymentRefresh: { limit: 20, windowMs: MINUTE },
  ticketRename: { limit: 30, windowMs: MINUTE },
  // Drawing a PDF takes some work.
  ticketPdf: { limit: 20, windowMs: MINUTE },
  // Provider callbacks that were refused (bad signature, unknown provider), per IP. Genuine ones are never counted:
  // a big sale sends many from a few addresses, and a refused one only costs a signature check.
  webhookRefused: { limit: 30, windowMs: MINUTE },
  // New baskets per network: each holds seats for minutes, so a script could empty a hall. A family, a school or an
  // office behind one address starts only a few.
  newBasket: { limit: 20, windowMs: 10 * MINUTE },
} satisfies Record<string, Limit>;
/** What a staff member can make the server send, per person: mail reputation is the instance's. */
export const STAFF_LIMITS = {
  testMail: { limit: 5, windowMs: 60 * MINUTE },
  invite: { limit: 30, windowMs: 60 * MINUTE },
  // Mail is the instance's reputation: sending tickets again is for the odd wrong address.
  resendOrderMail: { limit: 30, windowMs: 60 * MINUTE },
  // Files built on request (a PDF with images can take a moment): plenty for printing, not for hammering.
  export: { limit: 60, windowMs: 10 * MINUTE },
  // Scanning at the door: several phones on one account, and a scan per ticket when a group goes in together. Invalid
  // scans count too, they are the abuse; ticket codes are far too long to guess at this pace.
  scan: { limit: 300, windowMs: MINUTE },
} satisfies Record<string, Limit>;

const limiter = (name: string, limit: Limit) => processState(`api.rate-limit.${name}`, () => createRateLimiter(limit));

const tooMany = () => new ApiError(429, "too_many_requests", "Too many requests. Wait a moment and try again.");
const ipOf = (headers: Headers) => limitKey(headers, env().TRUSTED_PROXIES);

/**
 * Counts a request per client IP and refuses it above `limit`. `inTests: false`: off under
 * NODE_ENV=test, where every request comes from the same unknown address (like Better Auth's
 * own limit); src/api/rate-limit.int.test.ts runs as development to check it.
 */
export function limitPerIp(name: string, limit: Limit, options: { inTests?: boolean } = {}) {
  const counter = limiter(`ip.${name}`, limit);
  return createMiddleware(async (c, next) => {
    if (options.inTests === false && env().NODE_ENV === "test") return next();
    const key = ipOf(c.req.raw.headers);
    if (counter.isBlocked(key)) throw tooMany();
    counter.hit(key);
    await next();
  });
}

/**
 * A limit that only counts what went wrong (or what was costly), decided by the route itself: `blocked` before the work,
 * `count` after. Per client IP; off under NODE_ENV=test unless `inTests`, like limitPerIp.
 */
export function countPerIp(name: string, limit: Limit, options: { inTests?: boolean } = {}) {
  const counter = limiter(`ip.${name}`, limit);
  const off = () => options.inTests === false && env().NODE_ENV === "test";
  return {
    /** Throws 429 when this client is over the limit. */
    refuseWhenOver(headers: Headers) {
      if (!off() && counter.isBlocked(ipOf(headers))) throw tooMany();
    },
    count(headers: Headers) {
      if (!off()) counter.hit(ipOf(headers));
    },
  };
}

/** Counts a request per signed-in staff member; goes after requireStaff(). */
export function limitPerStaff(name: keyof typeof STAFF_LIMITS) {
  const counter = limiter(`staff.${name}`, STAFF_LIMITS[name]);
  return createMiddleware<StaffEnv>(async (c, next) => {
    const key = c.get("staff").user.id;
    if (counter.isBlocked(key)) throw tooMany();
    counter.hit(key);
    await next();
  });
}

/**
 * Refuses request bodies over `maxSize` bytes by calling `tooLarge` (which throws).
 *
 * Instead of hono/body-limit: when there is no Content-Length (a DELETE or POST without
 * body from a browser), that one rebuilds the request with `new Request(c.req.raw, ...)`,
 * which throws for the Request object Next.js hands to route handlers. Here the request is
 * rebuilt from its URL instead.
 */
export function limitBody(maxSize: number, tooLarge: () => never) {
  return createMiddleware(async (c, next) => {
    const raw = c.req.raw;
    if (!raw.body) return next();
    const length = raw.headers.get("content-length");
    if (length !== null && !raw.headers.has("transfer-encoding")) {
      if (Number.parseInt(length, 10) > maxSize) tooLarge();
      return next();
    }

    // Unknown length: read it, and stop as soon as it is too large.
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = raw.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxSize) {
        await reader.cancel();
        tooLarge();
      }
      chunks.push(value);
    }
    c.req.raw = new Request(raw.url, {
      method: raw.method,
      headers: raw.headers,
      body: size > 0 ? Buffer.concat(chunks) : null,
      signal: raw.signal,
    });
    return next();
  });
}

/** Paths that take a whole seating plan: a bigger body limit than other JSON (src/api/app.ts). */
export const LARGE_BODY_PATHS = [/^\/api\/v1\/seating-plans\/[^/]+\/layout$/, /^\/api\/v1\/venues\/[^/]+\/seating-plans\/import$/];
export const MAX_LAYOUT_BODY_BYTES = 2 * 1024 * 1024;

// --- Access log
//
// One log line per API request, and an id to find it by: the request id in the answer
// (`X-Request-Id`) is also in the line, so a user's report leads to the log. The route
// pattern is logged, not the path: paths hold invite and reset tokens, and the query is left out.

const VALID_ID = /^[A-Za-z0-9._-]{8,100}$/;

declare module "hono" {
  interface ContextVariableMap {
    /** The id of this request (X-Request-Id): in the access log, the error log and every problem response. */
    requestId: string;
  }
}

export const accessLog = createMiddleware(async (c, next) => {
  const incoming = c.req.header("x-request-id");
  const requestId = incoming && VALID_ID.test(incoming) ? incoming : crypto.randomUUID();
  c.header("x-request-id", requestId);
  c.set("requestId", requestId);
  const started = performance.now();
  await next();
  const entry = {
    requestId,
    method: c.req.method,
    // The last matched route is the handler: Hono resets the route index to this middleware after next().
    route: routePath(c, -1),
    status: c.res.status,
    ms: Math.round(performance.now() - started),
  };
  // A health check runs every few seconds: not worth a line each.
  if (/\/health(\/|$)/.test(entry.route)) logger.debug(entry, "api request");
  else logger.info(entry, "api request");
});

/**
 * Tickets one network may hold at once over all its live baskets: plenty for a school or club where many
 * families buy on one wifi (or a phone network that shares addresses), far from a whole hall. `inTests`:
 * off under NODE_ENV=test unless a test turns it on (every test request has the same address).
 */
export const NETWORK_HOLDS = { maxTickets: 150, inTests: false };
const holdTracker = processState("api.network-holds", () => createHoldTracker());

/** Tickets held per network (src/core/security/throttle.ts): checked before a hold, kept up to date after it. */
export const networkHolds = {
  /** Throws 429 `too_many_held` when `adding` more tickets would put this network over the cap. */
  refuseWhenOver(headers: Headers, token: string | null, adding: number) {
    if (env().NODE_ENV === "test" && !NETWORK_HOLDS.inTests) return;
    if (holdTracker.heldElsewhere(ipOf(headers), token) + adding > NETWORK_HOLDS.maxTickets) {
      throw new DomainError("too_many_held");
    }
  },
  record(
    headers: Headers,
    token: string,
    cart: {
      seats: unknown[];
      places: { quantity: number; persons: number }[];
      flexPasses: unknown[];
      subscription: { seats: unknown[] } | null;
      expiresAt: Date;
    },
  ) {
    const tickets =
      cart.seats.length +
      cart.flexPasses.length +
      (cart.subscription?.seats.length ?? 0) +
      cart.places.reduce((sum, p) => sum + p.quantity * p.persons, 0);
    holdTracker.record(ipOf(headers), token, tickets, cart.expiresAt);
  },
  /** The basket became an order whose payment holds its seats until `until`. */
  extend(token: string, until: Date) {
    holdTracker.extend(token, until);
  },
};
