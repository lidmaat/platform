ALTER TABLE "staff_invite" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "email_log_status_idx" ON "email_log" USING btree ("status") WHERE "email_log"."status" <> 'sent';--> statement-breakpoint
CREATE INDEX "staff_invite_invited_by_idx" ON "staff_invite" USING btree ("invited_by_user_id");--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_locale" CHECK ("email_log"."locale" in ('nl', 'en'));--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_default_locale" CHECK ("organization"."default_locale" in ('nl', 'en'));--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_enabled_locales" CHECK ("organization"."enabled_locales" <@ array['nl', 'en'] and "organization"."default_locale" = any("organization"."enabled_locales"));--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_legal_form" CHECK ("organization"."legal_form" is null or "organization"."legal_form" in ('vzw', 'ivzw', 'stichting', 'feitelijke_vereniging', 'other'));--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_brand_color" CHECK ("organization"."brand_color" is null or "organization"."brand_color" ~ '^#[0-9a-f]{6}$');