import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// The one-time tokens of the dashboard's single sign-on that were used (src/modules/auth/sso.ts). The jti is unique, so a
// token works once. Rows are removed once the token has expired anyway.
export const ssoTokenUse = pgTable(
  "sso_token_use",
  {
    jti: text("jti").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sso_token_use_expires_idx").on(t.expiresAt)],
);
