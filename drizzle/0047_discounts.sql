CREATE TYPE "public"."discount_kind" AS ENUM('percentage', 'amount');--> statement-breakpoint
CREATE TABLE "discount" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" jsonb NOT NULL,
	"code" text,
	"active" boolean DEFAULT true NOT NULL,
	"kind" "discount_kind" NOT NULL,
	"value" integer NOT NULL,
	"combinable" boolean DEFAULT false NOT NULL,
	"all_tickets" boolean DEFAULT true NOT NULL,
	"min_tickets" integer,
	"min_dates" integer,
	"max_tickets_per_order" integer,
	"max_uses" integer,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discount_code_unique" UNIQUE("code"),
	CONSTRAINT "discount_value" CHECK ("discount"."value" > 0 and ("discount"."kind" <> 'percentage' or "discount"."value" <= 100)),
	CONSTRAINT "discount_limits_positive" CHECK (coalesce("discount"."min_tickets", 1) > 0 and coalesce("discount"."min_dates", 1) > 0 and coalesce("discount"."max_tickets_per_order", 1) > 0 and coalesce("discount"."max_uses", 1) > 0),
	CONSTRAINT "discount_period" CHECK ("discount"."valid_from" is null or "discount"."valid_until" is null or "discount"."valid_from" < "discount"."valid_until")
);
--> statement-breakpoint
CREATE TABLE "discount_target" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"discount_id" uuid NOT NULL,
	"event_id" uuid,
	"subscription_id" uuid,
	"ticket_type_id" uuid,
	CONSTRAINT "discount_target_one" CHECK (num_nonnulls("discount_target"."event_id", "discount_target"."subscription_id", "discount_target"."ticket_type_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "order_discount" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"discount_id" uuid,
	"name" jsonb NOT NULL,
	"code" text,
	"amount_cents" integer NOT NULL,
	CONSTRAINT "order_discount_unique" UNIQUE("order_id","discount_id"),
	CONSTRAINT "order_discount_amount" CHECK ("order_discount"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "discount_target" ADD CONSTRAINT "discount_target_discount_id_discount_id_fk" FOREIGN KEY ("discount_id") REFERENCES "public"."discount"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_target" ADD CONSTRAINT "discount_target_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_target" ADD CONSTRAINT "discount_target_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discount_target" ADD CONSTRAINT "discount_target_ticket_type_id_ticket_type_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_discount" ADD CONSTRAINT "order_discount_discount_id_discount_id_fk" FOREIGN KEY ("discount_id") REFERENCES "public"."discount"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "discount_target_discount_idx" ON "discount_target" USING btree ("discount_id");--> statement-breakpoint
CREATE INDEX "discount_target_event_idx" ON "discount_target" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "discount_target_subscription_idx" ON "discount_target" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "discount_target_ticket_type_idx" ON "discount_target" USING btree ("ticket_type_id");--> statement-breakpoint
CREATE INDEX "order_discount_discount_idx" ON "order_discount" USING btree ("discount_id");