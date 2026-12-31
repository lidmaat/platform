import { type DomainError, type ErrorCode, ERRORS, type Problem } from "@/core/errors";
import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { RETRY_AFTER } from "./retry-after";

// Error responses follow RFC 9457 (application/problem+json), design doc 02 §2.20.
// `code` is stable and meant for programs (and for translating in the UI);
// `title`/`detail` are for humans reading logs or the raw response.

const ProblemSchema = z
  .object({
    type: z.string().openapi({ example: "about:blank" }),
    title: z.string().openapi({ example: "Bad Request" }),
    status: z.number().int().openapi({ example: 400 }),
    code: z.enum(Object.keys(ERRORS) as [ErrorCode, ...ErrorCode[]]).openapi({
      description: "Stable, for programs to switch on. Each response lists the codes it can carry.",
      example: "invalid_request",
    }),
    detail: z.string().optional().openapi({ example: "email: Invalid email address" }),
    errors: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .openapi({ description: "Per-field validation errors (only for invalid_request)." }),
    requestId: z.string().optional().openapi({
      description:
        "The id of the request (also the X-Request-Id header): give it when reporting a problem; it finds the server's log line.",
    }),
  })
  .openapi("Problem");

const titles: Partial<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  413: "Content Too Large",
  414: "URI Too Long",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  431: "Request Header Fields Too Large",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

/** Throw from a route or middleware; the app turns it into a problem response. Domain code throws a DomainError (src/core/errors.ts), which `onError` turns into the same. */
export class ApiError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly code: ErrorCode,
    public readonly detail?: string,
    public readonly errors?: Problem["errors"],
  ) {
    super(detail ?? code);
  }
}

function problemBody(
  status: number,
  code: string,
  detail?: string,
  errors?: Problem["errors"],
  requestId?: string,
): Problem & { requestId?: string } {
  return { type: "about:blank", title: titles[status] ?? "Error", status, code, detail, errors, requestId };
}

export function problem(c: Context, error: ApiError): Response {
  const body = problemBody(error.status, error.code, error.detail, error.errors, c.get("requestId"));
  const retryAfter = RETRY_AFTER[error.code];
  return c.body(JSON.stringify(body), error.status, {
    "Content-Type": "application/problem+json",
    ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
  });
}

/** For `responses` in createRoute: documents an error status with the Problem schema. */
export function problemResponse(description: string) {
  return { description, content: { "application/problem+json": { schema: ProblemSchema } } };
}

/** A DomainError as the problem response it stands for: status and detail from ERRORS. */
export function domainApiError(err: DomainError): ApiError {
  const [status, detail] = ERRORS[err.code];
  return new ApiError(status, err.code, detail, err.problems.length ? err.problems : undefined);
}
