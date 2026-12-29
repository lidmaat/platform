import { ROUTES } from "@/core/constants";
import type { Problem } from "@/core/errors";
import type { paths } from "@/api/openapi-types";
import { learnServerTime } from "@/lib/server-clock";

// Small fetch wrapper for pages calling /api/v1. Errors come back as RFC 9457 problems;
// network failures and unexpected answers become a problem with code "network_error".
// Paths, parameters, bodies and answers are typed by the API's own OpenAPI document
// (`pnpm api:export` regenerates src/api/openapi-types.ts), so a changed route fails the build.

export type ApiResult<T> = { ok: true; data: T } | { ok: false; problem: Problem };

/** Where a visitor without a (valid) session goes. */
const LOGIN_PATH = ROUTES.login;
const API_BASE = "/api/v1";
/** How long a call may take before the page gives up; an upload over a phone connection gets longer. */
export const TIMEOUT_MS = 60_000;
export const UPLOAD_TIMEOUT_MS = 120_000;

type Routes = { [K in keyof paths as K extends `${typeof API_BASE}${infer P}` ? P : never]: paths[K] };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Operation<M extends Method, P extends keyof Routes> = Routes[P] extends Record<Lowercase<M>, infer O> ? O : never;

type ApiPath<M extends Method> = { [P in keyof Routes]: Routes[P] extends Record<Lowercase<M>, object> ? P : never }[keyof Routes];

type Content<T> = T extends { content: infer C } ? C : never;
type Json<T> = Content<T> extends { "application/json": infer D } ? D : never;
type Body<O> = O extends { requestBody?: infer R } ? (Json<NonNullable<R>> extends never ? FormData : Json<NonNullable<R>>) : never;
type Answer<O> = O extends { responses: infer R }
  ? { [S in keyof R & (200 | 201 | 202 | 204)]: [Json<R[S]>] extends [never] ? undefined : Json<R[S]> }[keyof R & (200 | 201 | 202 | 204)]
  : never;
type PathParams<O> = O extends { parameters: { path?: infer P } } ? NonNullable<P> : never;
type QueryParams<O> = O extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never;

type Options<O> = ([PathParams<O>] extends [never] ? unknown : { params: PathParams<O> }) &
  ([QueryParams<O>] extends [never] ? unknown : { query: QueryParams<O> }) &
  (O extends { requestBody: unknown } ? { body: Body<O> } : O extends { requestBody?: unknown } ? { body?: Body<O> } : unknown);
type Args<O> = Record<string, never> extends Options<O> ? [options?: Options<O>] : [options: Options<O>];

/**
 * `path` is the route as documented (`/venues/{id}`); its parameters go in `params` and are
 * encoded, the query string's in `query`. `body` is sent as JSON, or as multipart when it is FormData (uploads).
 */
export async function apiRequest<M extends Method, P extends ApiPath<M>>(
  method: M,
  path: P,
  ...[options]: Args<Operation<M, P>>
): Promise<ApiResult<Answer<Operation<M, P>>>> {
  const { params, query, body } = (options ?? {}) as { params?: Record<string, string>; query?: Record<string, string>; body?: unknown };
  const search = query ? `?${new URLSearchParams(query)}` : "";
  const url = `${API_BASE}${path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params?.[name] ?? ""))}${search}`;
  let res: Response;
  const signal = AbortSignal.timeout(body instanceof FormData ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  const json = body !== undefined && !(body instanceof FormData);
  try {
    res = await fetch(url, {
      method,
      headers: json ? { "content-type": "application/json" } : undefined,
      body: json ? JSON.stringify(body) : body,
      signal,
    });
  } catch {
    return { ok: false, problem: signal.aborted ? timeoutProblem() : networkProblem() };
  }

  learnServerTime(res.headers.get("date"));
  const data: unknown = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  // The answer broke off half-way: without this check a cut-off success would pass for one without data.
  if (signal.aborted && data === undefined && res.status !== 204) return { ok: false, problem: timeoutProblem() };
  if (res.ok) return { ok: true, data: data as Answer<Operation<M, P>> };
  if (data && typeof data === "object" && "code" in data) {
    const problem = data as Problem;
    // The session ended (expired, signed out elsewhere): back to the login, not an error message.
    // A full page load, not a client navigation: nothing of the old session may stay in memory.
    if (problem.code === "not_signed_in" && typeof window !== "undefined") window.location.assign(LOGIN_PATH);
    return { ok: false, problem };
  }
  return { ok: false, problem: { ...networkProblem(), status: res.status } };
}

/** What a call that threw, or got no usable answer, counts as. */
function networkProblem(): Problem {
  return { type: "about:blank", title: "Network Error", status: 0, code: "network_error" };
}

/** The server did not answer in time. What was asked may still have happened. */
function timeoutProblem(): Problem {
  return { type: "about:blank", title: "Timeout", status: 0, code: "timeout" };
}

/** Runs a call that must give an ApiResult; one that throws becomes a network problem. */
export async function settle<T>(call: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  try {
    return await call();
  } catch {
    return { ok: false, problem: networkProblem() };
  }
}
