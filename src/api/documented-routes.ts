import { type OpenAPIHono, z } from "@hono/zod-openapi";
import { LOCALES } from "@/core/locale";
import { errorResponses } from "./kit";
import { sessionSecurity } from "./middleware";

// Routes that answer with a file, a stream or a provider's callback instead of JSON: plain Hono routes
// (routes/exports.ts, tickets.ts, realtime.ts, payments.ts), described here so the OpenAPI document lists every
// route a client can use. Only the description: what they do is in their own files.

const pathId = (name: string, description: string) => z.string().openapi({ param: { name, in: "path" }, description });

const file = (type: string, description: string) => ({
  description,
  headers: { "Content-Disposition": { schema: { type: "string" as const }, description: 'attachment; filename="…"' } },
  content: { [type]: { schema: { type: "string" as const, format: "binary" } } },
});

export function documentNonJsonRoutes(api: OpenAPIHono) {
  const registry = api.openAPIRegistry;

  registry.registerPath({
    method: "get",
    path: `/orders/{token}/tickets.pdf`,
    tags: ["Tickets"],
    summary: "The tickets of an order as one PDF",
    description:
      "For whoever has the order's secret link (`/t/<token>`), once it is paid. When many PDFs are being made, " +
      "the answer is `503 pdf_busy`: try again in a moment.",
    request: { params: z.object({ token: pathId("token", "The order's secret from its link.") }) },
    responses: {
      200: file("application/pdf", "One page per ticket, with its QR code."),
      ...errorResponses("order_not_found", "too_many_requests", "pdf_busy"),
    },
  });

  registry.registerPath({
    method: "get",
    path: `/performances/{id}/guests.csv`,
    tags: ["Exports"],
    summary: "The guest list of a date as CSV",
    security: sessionSecurity,
    request: {
      params: z.object({ id: pathId("id", "The performance id (UUID).") }),
      query: z.object({ locale: z.enum(LOCALES).optional().openapi({ description: "Language of the column names." }) }),
    },
    responses: {
      200: file("text/csv", "One row per ticket; UTF-8."),
      ...errorResponses("not_signed_in", "not_staff", "missing_permission", "performance_not_found", "too_many_requests"),
    },
  });

  registry.registerPath({
    method: "get",
    path: `/performances/{id}/name-cards.pdf`,
    tags: ["Exports"],
    summary: "The name cards of a date as PDF",
    security: sessionSecurity,
    request: { params: z.object({ id: pathId("id", "The performance id (UUID).") }) },
    responses: {
      200: file("application/pdf", "The cards as the event's name card design lays them out."),
      ...errorResponses(
        "not_signed_in",
        "not_staff",
        "missing_permission",
        "performance_not_found",
        "name_card_missing",
        "too_many_requests",
        "pdf_busy",
      ),
    },
  });

  registry.registerPath({
    method: "get",
    path: `/realtime/stream`,
    tags: ["Live"],
    summary: "Live updates of one room (Server-Sent Events)",
    description:
      "Rooms: `performance:<event-slug>/<performance-slug>` (the seat map, anyone), `order:<token>` (an order's " +
      "status, with its secret), `admin:orders` (staff with `orders.view`). Every message is a JSON `data:` line. " +
      "The event `ready` comes first and again after an interruption: then load the state again, as something may " +
      "have been missed. A comment line every 25 s keeps the connection open. A stream opened with a session is " +
      "closed once that session no longer gives the room; reconnecting is then refused.",
    request: { query: z.object({ room: z.string().openapi({ example: "admin:orders" }) }) },
    responses: {
      200: { description: "The stream.", content: { "text/event-stream": { schema: { type: "string" } } } },
      ...errorResponses("not_signed_in", "missing_permission", "not_found", "too_many_streams"),
    },
  });

  registry.registerPath({
    method: "post",
    path: `/webhooks/{provider}`,
    tags: ["Payments"],
    summary: "A payment provider's callback",
    description:
      "For the provider only, set up in its dashboard. Checked by the provider's own signature; the payment's " +
      "status is then asked from the provider again, so the body is never trusted on its own.",
    request: { params: z.object({ provider: pathId("provider", "The provider, e.g. `stripe`.") }) },
    responses: {
      200: {
        description: "Kept (or ignored: genuine, but not for this instance).",
        content: { "application/json": { schema: z.object({ result: z.string() }) } },
      },
      ...errorResponses("webhook_invalid", "too_many_requests"),
    },
  });
}
