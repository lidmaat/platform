CREATE TYPE "public"."waiting_status" AS ENUM('waiting', 'offered', 'expired', 'left');--> statement-breakpoint
ALTER TYPE "public"."check_in_result" ADD VALUE 'no_visits_left';--> statement-breakpoint
ALTER TYPE "public"."pass_scan" ADD VALUE 'visits';--> statement-breakpoint
CREATE TABLE "waiting_list_entry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"performance_id" uuid NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"email" text NOT NULL,
	"locale" text NOT NULL,
	"quantity" integer NOT NULL,
	"tickets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "waiting_status" DEFAULT 'waiting' NOT NULL,
	"order_id" uuid,
	"token_hash" text NOT NULL,
	"token_sealed" text NOT NULL,
	"offered_at" timestamp with time zone,
	"skipped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waiting_list_entry_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "waiting_list_quantity" CHECK ("waiting_list_entry"."quantity" > 0),
	CONSTRAINT "waiting_list_offer" CHECK ("waiting_list_entry"."status" <> 'offered' or "waiting_list_entry"."offered_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "performance" ADD COLUMN "time_slot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "visits" integer;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "flex_dates" integer;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waiting_list_performance_idx" ON "waiting_list_entry" USING btree ("performance_id","status","created_at");--> statement-breakpoint
CREATE INDEX "waiting_list_order_idx" ON "waiting_list_entry" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "waiting_list_once" ON "waiting_list_entry" USING btree ("performance_id","email") WHERE "waiting_list_entry"."status" in ('waiting', 'offered');--> statement-breakpoint
ALTER TABLE "performance" ADD CONSTRAINT "performance_slot_ends" CHECK (not "performance"."time_slot" or "performance"."ends_at" is not null);--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_visits" CHECK ((coalesce("ticket_type"."pass_scan"::text, '') = 'visits') = ("ticket_type"."visits" is not null) and coalesce("ticket_type"."visits", 2) > 1 and ("ticket_type"."visits" is null or "ticket_type"."persons" = 1));--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_flex" CHECK ("ticket_type"."flex_dates" is null or ("ticket_type"."flex_dates" > 1 and "ticket_type"."pass_scan" is null and "ticket_type"."persons" = 1 and "ticket_type"."subscription_id" is null));