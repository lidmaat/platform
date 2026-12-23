import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { ROUTES } from "@/core/constants";
import { env } from "@/env";
import { logger } from "@/server/logger";
import { recordAccountEvent } from "./hooks";
import { consumeSsoToken } from "./sso";

// POST /api/auth/sso/consume: the dashboard's "open beheer" button posts a form here (the token is in the body, never in a
// URL). A good token gives a normal staff session, goes in the activity log and goes to the dashboard; anything else goes to the
// login page with `?sso=failed`, which says that it did not work but not why (the reason is in our log). The origin of the
// dashboard is a trusted origin for this path only (src/modules/auth/index.ts).

export const SSO_CONSUME_PATH = "/api/auth/sso/consume";

export const dashboardSso = () => ({
  id: "dashboard-sso",
  endpoints: {
    consumeDashboardSso: createAuthEndpoint(
      "/sso/consume",
      {
        method: "POST",
        body: z.object({ token: z.string().max(2048) }),
        metadata: { allowedMediaTypes: ["application/x-www-form-urlencoded", "application/json"] },
      },
      async (ctx) => {
        const base = env().APP_URL;
        const refused = `${base}${ROUTES.login}?sso=failed`;
        const result = await consumeSsoToken(ctx.body.token);
        if ("refused" in result) {
          logger.warn({ reason: result.refused }, "dashboard single sign-on refused");
          throw ctx.redirect(refused);
        }
        const session = await ctx.context.internalAdapter.createSession(result.user.id);
        const found = await ctx.context.internalAdapter.findUserById(result.user.id);
        if (!found) throw ctx.redirect(refused);
        await setSessionCookie(ctx, { session, user: found });
        await recordAccountEvent("account.sso_sign_in", result.user, ctx.request?.headers ?? ctx.headers);
        logger.info({ userId: result.user.id }, "signed in through the dashboard");
        throw ctx.redirect(`${base}${ROUTES.dashboard}`);
      },
    ),
  },
});
