CREATE TYPE "public"."domain_source" AS ENUM('initial', 'custom');--> statement-breakpoint
CREATE TYPE "public"."domain_status" AS ENUM('pending_dns', 'active', 'error');--> statement-breakpoint
CREATE TABLE "domain" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hostname" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"source" "domain_source" NOT NULL,
	"status" "domain_status" DEFAULT 'pending_dns' NOT NULL,
	"verification_token" text,
	"verified_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"name" text NOT NULL,
	"display_name" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"legal_form" text,
	"enterprise_number" text,
	"vat_number" text,
	"vat_liable" boolean DEFAULT false NOT NULL,
	"address" jsonb,
	"default_locale" text DEFAULT 'nl' NOT NULL,
	"enabled_locales" text[] DEFAULT '{nl,en}' NOT NULL,
	"timezone" text DEFAULT 'Europe/Brussels' NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"brand_color" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_singleton" CHECK ("organization"."id" = true)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "domain_hostname_unique" ON "domain" USING btree (lower("hostname"));--> statement-breakpoint
CREATE UNIQUE INDEX "domain_one_primary" ON "domain" USING btree ("is_primary") WHERE "domain"."is_primary";