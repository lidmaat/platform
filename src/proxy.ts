import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { env } from "@/env";
import { ROUTES } from "@/core/constants";
import { SESSION_COOKIE } from "@/core/security/permissions";
import { contentSecurityPolicy, isHttps, securityHeaders } from "@/server/http";

// Runs before every request (Next.js Proxy). Sets the security headers here rather than in
// next.config.ts, whose headers are fixed at build time: HSTS follows the APP_URL of the
// running instance, and every page gets its own CSP nonce. It also sends visitors without a
// session from the dashboard to the login.

/** Responses that are no page: JSON, images, the event stream. */
const NOT_A_PAGE = /^\/(api|media)\//;

const AUTH_PREFIX = `${ROUTES.dashboard}/auth`;
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * Every path under /dashboard except the login pages needs a session (design doc 14 §4, V5). Checked here,
 * before Next.js looks for the route, so a page that exists and one that does not behave the same for
 * a visitor without one. Only whether the cookie is there: the pages still check the session itself,
 * and a forged or expired cookie ends up at the login there.
 */
export function needsLogin(path: string, hasSessionCookie: boolean): boolean {
  return !hasSessionCookie && under(path, ROUTES.dashboard) && !under(path, AUTH_PREFIX);
}

export function proxy(request: NextRequest) {
  const { APP_URL, NODE_ENV } = env();
  const path = request.nextUrl.pathname;
  const signedIn = request.cookies.has(SESSION_COOKIE) || request.cookies.has(`__Secure-${SESSION_COOKIE}`);

  const nonce = NOT_A_PAGE.test(path) ? undefined : randomBytes(16).toString("base64");
  const csp = contentSecurityPolicy({ nonce, https: isHttps(APP_URL), dev: NODE_ENV === "development" });

  let response: NextResponse;
  if (needsLogin(path, signedIn)) {
    response = NextResponse.redirect(new URL(ROUTES.login, request.url));
  } else {
    // Next.js takes the nonce for its own scripts from the policy on the request.
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("content-security-policy", csp);
    response = NextResponse.next({ request: { headers: requestHeaders } });
  }
  for (const [name, value] of Object.entries(securityHeaders(APP_URL, { embeddable: path.startsWith("/media/") })))
    response.headers.set(name, value);
  response.headers.set("Content-Security-Policy", csp);
  return response;
}
