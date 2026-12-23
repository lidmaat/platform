import { DomainError } from "@/core/errors";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { MAX_NAME_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/core/constants";
import { requestIp, userActor } from "@/modules/audit";
import { loadStaffSession } from "@/modules/auth";
import { permissions, type StaffRole } from "@/core/security/permissions";
import { acceptInvite, createInvite, findInvite, listInvites, resendInvite, revokeInvite } from "@/modules/staff";
import { changeStaffRole, listStaff, removeStaffAccess, transferOwnership, updateProfile } from "@/modules/staff";
import { ApiError } from "../problem";
import { IdParams, LocalizedTextSchema, actorOf, defineRoute, iso, optionalSecurity, safeText } from "../kit";
import { PUBLIC_LIMITS, limitPerIp, limitPerStaff, type StaffEnv, type UserEnv } from "../middleware";
import { LOCALES } from "@/core/locale";

// Staff accounts and invites (design doc 02 §2.6, design doc 05 §6). Managing needs staff.manage;
// opening and accepting an invite only needs the link.

export const RoleRefSchema = z
  .object({
    id: z.uuid(),
    key: z.string().nullable().openapi({
      description: "Which starting role it is (`admin`, `board`, `box_office`, `scanner`), or null for the organization's own.",
    }),
    name: LocalizedTextSchema,
  })
  .openapi("RoleRef");
const roleRef = (r: StaffRole) => ({ id: r.id, key: r.key, name: r.name });
const RoleSchema = RoleRefSchema;
// Tokens are always 43 characters of base64url: anything else is refused before the database.
const TokenParams = z.object({
  token: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/, "Not a valid link")
    .openapi({ param: { name: "token", in: "path" } }),
});

const StaffMemberSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    role: RoleSchema,
    owner: z.boolean().openapi({ description: "The owner: an admin no other admin can demote or remove." }),
    twoFactorEnabled: z.boolean().openapi({ description: "Has two-step verification turned on." }),
    since: z.iso.datetime(),
  })
  .openapi("StaffMember");

const InviteSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    role: RoleSchema,
    invitedBy: z.string().nullable().openapi({ description: "Name of who (last) sent the invite." }),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime().openapi({ description: "In the past = expired; resend for a new link." }),
  })
  .openapi("StaffInvite");

const listStaffRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "get",
  path: "/staff",
  summary: "List staff",
  description: "Everyone with access to the admin, by name.",
  ok: [200, "Staff", z.object({ staff: z.array(StaffMemberSchema) })],
});

const changeRoleRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "patch",
  path: "/staff/{id}",
  summary: "Change a role",
  description:
    "You cannot change your own role, nor the owner's, and there is always at least one admin. Only to and from a role " +
    "with nothing more than you may do yourself.",
  params: IdParams,
  body: z.object({ roleId: z.uuid() }).openapi("ChangeRole"),
  ok: [204, "Changed"],
  errors: [
    "invalid_request",
    "staff_not_found",
    "role_not_found",
    "cannot_change_self",
    "owner_protected",
    "last_admin",
    "permission_not_yours",
    "not_allowed",
  ],
});

const transferOwnershipRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "post",
  path: "/staff/{id}/ownership",
  summary: "Hand ownership over",
  description: "Only the owner can, and only to another admin. The previous owner stays an admin.",
  params: IdParams,
  ok: [204, "Handed over"],
  errors: ["staff_not_found", "cannot_change_self", "owner_must_be_admin", "not_owner", "permission_not_yours", "not_allowed"],
});

const removeRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "delete",
  path: "/staff/{id}",
  summary: "Remove access",
  description: "Removes the role and signs the person out everywhere. The login stays, so they can be invited again.",
  params: IdParams,
  ok: [204, "Removed"],
  errors: ["staff_not_found", "cannot_change_self", "owner_protected", "last_admin", "permission_not_yours", "not_allowed"],
});

const listInvitesRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "get",
  path: "/staff/invites",
  summary: "List open invites",
  description: "Invites not accepted or revoked yet, newest first. Includes expired ones.",
  ok: [200, "Open invites", z.object({ invites: z.array(InviteSchema) })],
});

const createInviteRoute = defineRoute({
  perm: "staff.manage",
  // Inviting sends mail: a limit per person.
  limit: limitPerStaff("invite"),
  tag: "Staff",
  method: "post",
  path: "/staff/invites",
  summary: "Invite someone",
  description:
    "Mails a link that works once: for 2 days when the role can hand out access or change the organization, else for 7. " +
    "An earlier open invite to the same address stops working. Only for a role with nothing more than you may do yourself.",
  body: z.object({ email: z.email().max(254).openapi({ example: "jan@deplanken.be" }), roleId: z.uuid() }).openapi("CreateInvite"),
  ok: [201, "Invited", z.object({ id: z.uuid() })],
  errors: ["invalid_request", "already_staff", "role_not_found", "permission_not_yours", "not_allowed"],
});

const resendInviteRoute = defineRoute({
  perm: "staff.manage",
  limit: limitPerStaff("invite"),
  tag: "Staff",
  method: "post",
  path: "/staff/invites/{id}/resend",
  summary: "Resend an invite",
  description: `Mails a new link with a fresh expiry (as when inviting); the previous link stops working.`,
  params: IdParams,
  ok: [204, "Sent again"],
  errors: ["invite_not_found", "permission_not_yours", "not_allowed"],
});

const revokeInviteRoute = defineRoute({
  perm: "staff.manage",
  tag: "Staff",
  method: "delete",
  path: "/staff/invites/{id}",
  summary: "Revoke an invite",
  params: IdParams,
  ok: [204, "Revoked"],
  errors: ["invite_not_found", "permission_not_yours", "not_allowed"],
});

const getInviteRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("find-invite", PUBLIC_LIMITS.findInvite),
  tag: "Invites",
  method: "get",
  path: "/invites/{token}",
  summary: "Open an invite",
  description: "What the invite link is for. `hasAccount`: the address already has a login, so sign in to accept.",
  params: TokenParams,
  ok: [200, "A working invite", z.object({ email: z.string(), role: RoleSchema, hasAccount: z.boolean() }).openapi("InviteInfo")],
  errors: ["invite_invalid"],
});

const acceptInviteRoute = defineRoute({
  auth: "public",
  // Without a session and hashing a password: limited per client.
  limit: limitPerIp("accept-invite", PUBLIC_LIMITS.acceptInvite),
  security: optionalSecurity("Session"),
  tag: "Invites",
  method: "post",
  path: "/invites/{token}/accept",
  summary: "Accept an invite",
  description:
    "Without a login yet: send `name` and `password`; afterwards sign in via Better Auth (`/api/auth`). " +
    "With a login: sign in as the invited address first and send an empty body.",
  params: TokenParams,
  body: z
    .object({
      name: safeText(MAX_NAME_LENGTH).min(1).optional().openapi({ example: "Jan Claes" }),
      password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH).optional(),
    })
    // Half a new account is a mistake, not a request to use the session.
    .refine((b) => (b.name === undefined) === (b.password === undefined), {
      message: "Send both name and password, or neither.",
      path: ["password"],
    })
    .openapi("AcceptInvite"),
  bodyOptional: true,
  ok: [200, "Accepted", z.object({ email: z.string() })],
  // `not_signed_in`: the address has a login, so sign in first.
  errors: ["invalid_request", "not_signed_in", "wrong_account", "invite_invalid", "email_taken", "already_staff"],
});

export const staffRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listStaffRoute, async (c) => {
    const members = await listStaff();
    return c.json(
      {
        staff: members.map((m) => ({
          id: m.id,
          name: m.name,
          email: m.email,
          role: roleRef(m.role),
          owner: m.isOwner,
          twoFactorEnabled: m.twoFactorEnabled,
          since: iso(m.since),
        })),
      },
      200,
    );
  })
  .openapi(changeRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { roleId } = c.req.valid("json");
    await changeStaffRole({ staffId: id, roleId, actor: actorOf(c) });
    return c.body(null, 204);
  })
  .openapi(transferOwnershipRoute, async (c) => {
    await transferOwnership({ staffId: c.req.valid("param").id, actor: actorOf(c) });
    return c.body(null, 204);
  })
  .openapi(removeRoute, async (c) => {
    const { id } = c.req.valid("param");
    await removeStaffAccess({ staffId: id, actor: actorOf(c) });
    return c.body(null, 204);
  })
  .openapi(listInvitesRoute, async (c) => {
    const invites = await listInvites();
    return c.json(
      { invites: invites.map((i) => ({ ...i, role: roleRef(i.role), createdAt: iso(i.createdAt), expiresAt: iso(i.expiresAt) })) },
      200,
    );
  })
  .openapi(createInviteRoute, async (c) => {
    const { email, roleId } = c.req.valid("json");
    const { user } = c.get("staff");
    const { id } = await createInvite({ email, roleId, inviter: user, actor: actorOf(c) });
    return c.json({ id }, 201);
  })
  .openapi(resendInviteRoute, async (c) => {
    const { id } = c.req.valid("param");
    await resendInvite({ id, inviter: c.get("staff").user, actor: actorOf(c) });
    return c.body(null, 204);
  })
  .openapi(revokeInviteRoute, async (c) => {
    await revokeInvite(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(getInviteRoute, async (c) => {
    const invite = await findInvite(c.req.valid("param").token);
    if (!invite) throw new DomainError("invite_invalid");
    return c.json({ ...invite, role: roleRef(invite.role) }, 200);
  })
  .openapi(acceptInviteRoute, async (c) => {
    const { token } = c.req.valid("param");
    const body = c.req.valid("json") ?? {};
    const { name, password } = body;
    if (name !== undefined && password !== undefined) {
      const result = await acceptInvite(token, { newAccount: { name, password }, ip: requestIp(c.req.raw.headers) });
      return c.json(result, 200);
    }
    const session = await loadStaffSession(c.req.raw.headers);
    if (!session) throw new ApiError(401, "not_signed_in", "Sign in with the invited address, or send name and password.");
    const result = await acceptInvite(token, { signedInUserId: session.user.id, ip: requestIp(c.req.raw.headers) });
    return c.json(result, 200);
  });

const MeSchema = z
  .object({
    user: z.object({ id: z.uuid(), name: z.string(), email: z.email() }),
    role: RoleRefSchema,
    permissions: z.array(z.enum(permissions)).openapi({
      description: "What this account may do; the admin uses it to show or hide actions.",
    }),
  })
  .openapi("Me");

const route = defineRoute({
  tag: "Session",
  method: "get",
  path: "/me",
  summary: "Current staff member",
  description: "The signed-in staff member, their role and their permissions.",
  ok: [200, "Signed in", MeSchema],
});

const UpdateMeSchema = z
  .object({
    name: safeText(MAX_NAME_LENGTH).min(1).optional().openapi({ example: "An Peeters" }),
    locale: z.enum(LOCALES).nullable().optional().openapi({
      description: "Own language for mails. null = none (follow the browser, then the organization).",
    }),
  })
  .openapi("UpdateMe");

const updateRoute = defineRoute({
  auth: "user",
  tag: "Session",
  method: "patch",
  path: "/me",
  summary: "Update your own details",
  description:
    "Name and language of the signed-in user, staff or not (your own account in the dashboard). Password and 2FA go through Better Auth (`/api/auth`).",
  body: UpdateMeSchema,
  ok: [204, "Saved"],
  errors: ["invalid_request"],
});

export const meRoutes = new OpenAPIHono<StaffEnv & UserEnv>()
  .openapi(route, (c) => {
    const { user, role } = c.get("staff");
    return c.json({ user, role: roleRef(role), permissions: [...role.permissions] }, 200);
  })
  .openapi(updateRoute, async (c) => {
    const { user } = c.get("user");
    await updateProfile(user.id, c.req.valid("json"), userActor(user, c.req.raw.headers));
    return c.body(null, 204);
  });
