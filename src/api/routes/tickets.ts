import { Hono } from "hono";
import { DomainError } from "@/core/errors";
import { TOKEN_PATTERN } from "@/core/orders";
import { renderTicketPdf } from "@/modules/orders";
import { PUBLIC_LIMITS, limitPerIp } from "../middleware";

// The tickets of an order as one PDF, for whoever has the order's secret (design doc 02 §2.12). A file, not
// JSON: a plain route, described for OpenAPI in ../documented-routes.ts. The order page and the mail link to it.

export const ticketRoutes = new Hono().get("/orders/:token/tickets.pdf", limitPerIp("ticket-pdf", PUBLIC_LIMITS.ticketPdf), async (c) => {
  const token = c.req.param("token");
  const file = TOKEN_PATTERN.test(token) ? await renderTicketPdf(token, { download: true }) : null;
  // Not paid yet counts as not there: there is nothing to hand out.
  if (!file) throw new DomainError("order_not_found");
  return new Response(new Uint8Array(file.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
});
