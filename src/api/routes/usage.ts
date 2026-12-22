import { OpenAPIHono, z } from "@hono/zod-openapi";
import { measureUsage, dashboardMayReadUsage } from "@/modules/usage";
import { defineRoute } from "../kit";
import { ApiError } from "../problem";

// For the hosted dashboard only (a token signed with its key, the same trust as single sign-on): how much this instance is used.

const UsageSchema = z
  .object({
    tickets: z.int().openapi({ description: "Valid tickets of orders confirmed in the last 12 months." }),
    members: z.int().openapi({ description: "Different buyers who paid a membership fee in the last 12 months." }),
    windowDays: z.int(),
    measuredAt: z.iso.datetime(),
  })
  .openapi("Usage");

const usageRoute = defineRoute({
  auth: "public",
  tag: "System",
  method: "get",
  path: "/usage",
  summary: "Usage figures for the hosted dashboard",
  description:
    "Counts only, no personal data. Needs `Authorization: Bearer <token>` signed by the dashboard (lidmaat-usage, valid for a minute). " +
    "Everyone else, and an instance without a dashboard key, gets the same answer as a route that does not exist.",
  security: [{ DashboardToken: [] }],
  ok: [200, "The figures", UsageSchema],
  errors: ["not_found"],
});

export const usageRoutes = new OpenAPIHono().openapi(usageRoute, async (c) => {
  if (!dashboardMayReadUsage(c.req.header("authorization"))) throw new ApiError(404, "not_found", "No such route.");
  return c.json(await measureUsage(), 200);
});
