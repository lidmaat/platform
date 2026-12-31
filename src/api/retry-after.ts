import { type ErrorCode } from "@/core/errors";

/**
 * Seconds to wait before trying again, for the problems where waiting helps. Sent as the `Retry-After`
 * header on the JSON problem (src/api/problem.ts) and the file-error page (src/api/file-error-page.ts).
 */
export const RETRY_AFTER: Partial<Record<ErrorCode, number>> = { pdf_busy: 5, shutting_down: 5, too_many_requests: 60 };

/**
 * Mirrors Better Auth's non-standard `X-Retry-After` (seconds) to the standard `Retry-After` header on its
 * 429 responses, so clients and tools that read the standard header back off too. A response that already
 * has `Retry-After`, or none to mirror, is returned unchanged.
 */
export function withRetryAfter(res: Response): Response {
  const seconds = res.headers.get("X-Retry-After");
  if (!seconds || res.headers.has("Retry-After")) return res;
  const headers = new Headers(res.headers);
  headers.set("Retry-After", seconds);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
