CREATE TYPE "public"."payment_provider_mode" AS ENUM('test', 'live');--> statement-breakpoint
CREATE TABLE "payment_provider_account" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"mode" "payment_provider_mode" DEFAULT 'test' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credentials_sealed" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_provider_account_provider_unique" ON "payment_provider_account" USING btree ("provider");