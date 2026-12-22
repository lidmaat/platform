import { Hono } from "hono";
import { z } from "@hono/zod-openapi";
import { DomainError } from "@/core/errors";
import { LOCALES } from "@/core/locale";
import { guestsCsv, renderNameCards } from "@/modules/orders";
import { limitPerStaff, requireStaff, type StaffEnv } from "../middleware";

// Files about one date for the staff (design doc 05 §7): the guest list as CSV and the name cards as PDF. Files, not JSON:
// plain routes, described for OpenAPI in ../documented-routes.ts. The date page links to them.

const Id = z.uuid();
const Locale = z.enum(LOCALES).optional();

const attachment = (filename: string, type: string) => ({
  "Content-Type": type,
  "Content-Disposition": `attachment; filename="${filename}"`,
  "Cache-Control": "private, no-store",
});

function performanceId(raw: string): string {
  const id = Id.safeParse(raw);
  if (!id.success) throw new DomainError("performance_not_found");
  return id.data;
}

export const exportRoutes = new Hono<StaffEnv>()
  .get("/performances/:id/guests.csv", requireStaff("orders.view"), limitPerStaff("export"), async (c) => {
    const locale = Locale.safeParse(c.req.query("locale") || undefined);
    const file = await guestsCsv(performanceId(c.req.param("id")), locale.success ? locale.data : undefined);
    if (!file) throw new DomainError("performance_not_found");
    return c.body(file.csv, 200, attachment(file.filename, "text/csv; charset=utf-8"));
  })
  .get("/performances/:id/name-cards.pdf", requireStaff("orders.view"), limitPerStaff("export"), async (c) => {
    const file = await renderNameCards(performanceId(c.req.param("id")));
    return c.body(new Uint8Array(file.pdf), 200, attachment(file.filename, "application/pdf"));
  });
