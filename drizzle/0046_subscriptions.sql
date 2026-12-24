CREATE TYPE "public"."subscription_status" AS ENUM('draft', 'published', 'closed');--> statement-breakpoint
CREATE TABLE "subscription_renewal" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"previous_order_id" uuid NOT NULL,
	"seat_keys" text[] NOT NULL,
	"token_hash" text NOT NULL,
	"token_sealed" text NOT NULL,
	"order_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_renewal_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "subscription_renewal_order_unique" UNIQUE("subscription_id","previous_order_id")
);
--> statement-breakpoint
CREATE TABLE "subscription" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"slug" text NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "subscription_status" DEFAULT 'draft' NOT NULL,
	"seating_plan_id" uuid NOT NULL,
	"sales_start_at" timestamp with time zone,
	"sales_end_at" timestamp with time zone,
	"renews_id" uuid,
	"renew_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_slug_unique" UNIQUE("slug"),
	CONSTRAINT "subscription_renewal" CHECK (("subscription"."renews_id" is null) = ("subscription"."renew_until" is null))
);
--> statement-breakpoint
CREATE TABLE "subscription_performance" (
	"subscription_id" uuid NOT NULL,
	"performance_id" uuid NOT NULL,
	CONSTRAINT "subscription_performance_subscription_id_performance_id_pk" PRIMARY KEY("subscription_id","performance_id")
);
--> statement-breakpoint
ALTER TABLE "ticket_type" ALTER COLUMN "event_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "subscription_id" uuid;--> statement-breakpoint
ALTER TABLE "subscription_renewal" ADD CONSTRAINT "subscription_renewal_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_renewal" ADD CONSTRAINT "subscription_renewal_previous_order_id_order_id_fk" FOREIGN KEY ("previous_order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_renewal" ADD CONSTRAINT "subscription_renewal_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_seating_plan_id_seating_plan_id_fk" FOREIGN KEY ("seating_plan_id") REFERENCES "public"."seating_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_renews_id_subscription_id_fk" FOREIGN KEY ("renews_id") REFERENCES "public"."subscription"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_performance" ADD CONSTRAINT "subscription_performance_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_performance" ADD CONSTRAINT "subscription_performance_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_renewal_previous_idx" ON "subscription_renewal" USING btree ("previous_order_id");--> statement-breakpoint
CREATE INDEX "subscription_renewal_order_idx" ON "subscription_renewal" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "subscription_performance_performance_idx" ON "subscription_performance" USING btree ("performance_id");--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "performance_seat_renewal_idx" ON "performance_seat" USING btree ("block_reason") WHERE "performance_seat"."block_reason" like 'renewal:%';--> statement-breakpoint
CREATE INDEX "ticket_type_subscription_idx" ON "ticket_type" USING btree ("subscription_id","sort_order");--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_owner" CHECK (("ticket_type"."event_id" is null) <> ("ticket_type"."subscription_id" is null));