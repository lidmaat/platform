CREATE TYPE "public"."ticket_pricing" AS ENUM('fixed', 'free');--> statement-breakpoint
CREATE TYPE "public"."ticket_visibility" AS ENUM('public', 'box_office_only');--> statement-breakpoint
CREATE TABLE "ticket_type" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pricing" "ticket_pricing" NOT NULL,
	"price_cents" integer,
	"visibility" "ticket_visibility" DEFAULT 'public' NOT NULL,
	"min_per_order" integer,
	"max_per_order" integer,
	"max_per_performance" integer,
	"requires_attendee_name" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_type_price" CHECK (("ticket_type"."pricing" = 'fixed' and "ticket_type"."price_cents" > 0) or ("ticket_type"."pricing" = 'free' and "ticket_type"."price_cents" is null)),
	CONSTRAINT "ticket_type_limits_positive" CHECK (coalesce("ticket_type"."min_per_order", 1) > 0 and coalesce("ticket_type"."max_per_order", 1) > 0 and coalesce("ticket_type"."max_per_performance", 1) > 0),
	CONSTRAINT "ticket_type_min_max" CHECK ("ticket_type"."min_per_order" is null or "ticket_type"."max_per_order" is null or "ticket_type"."min_per_order" <= "ticket_type"."max_per_order")
);
--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_type_event_idx" ON "ticket_type" USING btree ("event_id","sort_order");