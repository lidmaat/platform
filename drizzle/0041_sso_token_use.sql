CREATE TABLE "sso_token_use" (
	"jti" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "sso_token_use_expires_idx" ON "sso_token_use" USING btree ("expires_at");