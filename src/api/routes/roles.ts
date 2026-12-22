import { OpenAPIHono, z } from "@hono/zod-openapi";
import { permissions } from "@/core/security/permissions";
import { createRole, deleteRole, listRoles, updateRole } from "@/modules/staff";
import { IdParams, LocalizedTextSchema, RequiredLocalizedTextSchema, actorOf, defineRoute } from "../kit";
import { type StaffEnv } from "../middleware";

// The organization's roles (design doc 05 §6). Every staff member can read them (to see who may do what); making and changing
// them needs roles.manage. Nobody gives a role more than they may do themselves, nor changes their own role; the admin
// role (every permission) cannot be changed or removed.

const PermissionSchema = z.enum(permissions);

const RoleSchema = z
  .object({
    id: z.uuid(),
    key: z.string().nullable().openapi({ description: "Which starting role it is, or null for the organization's own." }),
    name: LocalizedTextSchema,
    permissions: z.array(PermissionSchema).openapi({ description: "In the order of the roles page. The admin: every one." }),
    fixed: z.boolean().openapi({ description: "The admin role: every permission, cannot be changed or removed." }),
    members: z.number().int().openapi({ description: "How many staff have it." }),
    invites: z.number().int().openapi({ description: "How many open invites give it." }),
  })
  .openapi("Role");

const RoleInputSchema = z.object({
  name: RequiredLocalizedTextSchema,
  permissions: z.array(PermissionSchema).max(permissions.length),
});

const listRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "get",
  path: "/roles",
  summary: "List the roles",
  description: "The starting roles first, then the organization's own.",
  ok: [200, "Roles", z.object({ roles: z.array(RoleSchema) })],
});

const createRoute = defineRoute({
  perm: "roles.manage",
  tag: "Staff",
  method: "post",
  path: "/roles",
  summary: "Make a role",
  body: RoleInputSchema,
  ok: [201, "Made", z.object({ id: z.uuid() })],
  errors: ["invalid_request", "permission_not_yours", "not_allowed"],
});

const updateRoute = defineRoute({
  perm: "roles.manage",
  tag: "Staff",
  method: "patch",
  path: "/roles/{id}",
  summary: "Change a role",
  description: "Its name and permissions; only permissions you have yourself may come or go. Not the admin role, nor your own.",
  params: IdParams,
  body: RoleInputSchema.partial(),
  ok: [204, "Changed"],
  errors: ["invalid_request", "role_not_found", "role_fixed", "role_own", "permission_not_yours", "not_allowed"],
});

const deleteRoute = defineRoute({
  perm: "roles.manage",
  tag: "Staff",
  method: "delete",
  path: "/roles/{id}",
  summary: "Remove a role",
  description: "Only one nobody has and no open invite gives.",
  params: IdParams,
  ok: [204, "Removed"],
  errors: ["role_not_found", "role_fixed", "role_own", "role_in_use", "not_allowed"],
});

export const roleRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) => c.json({ roles: (await listRoles()).map((r) => ({ ...r, permissions: [...r.permissions] })) }, 200))
  .openapi(createRoute, async (c) => c.json({ id: (await createRole(c.req.valid("json"), actorOf(c))).id }, 201))
  .openapi(updateRoute, async (c) => {
    await updateRole(c.req.valid("param").id, c.req.valid("json"), actorOf(c));
    return c.body(null, 204);
  })
  .openapi(deleteRoute, async (c) => {
    await deleteRole(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  });
