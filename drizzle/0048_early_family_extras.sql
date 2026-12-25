CREATE TABLE "extra" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"price_cents" integer NOT NULL,
	"stock" integer,
	"max_per_order" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extra_price" CHECK ("extra"."price_cents" >= 0),
	CONSTRAINT "extra_limits" CHECK (coalesce("extra"."stock", 0) >= 0 and coalesce("extra"."max_per_order", 1) > 0)
);
--> statement-breakpoint
CREATE TABLE "extra_item" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_line_id" uuid NOT NULL,
	"status" "ticket_status" DEFAULT 'valid' NOT NULL,
	"code" text NOT NULL,
	"handed_out_at" timestamp with time zone,
	"handed_out_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extra_item_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "ticket_limit" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"event_id" uuid NOT NULL,
	"max_per_performance" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_limit_positive" CHECK ("ticket_limit"."max_per_performance" > 0)
);
--> statement-breakpoint
CREATE TABLE "ticket_limit_type" (
	"limit_id" uuid NOT NULL,
	"ticket_type_id" uuid NOT NULL,
	CONSTRAINT "ticket_limit_type_limit_id_ticket_type_id_pk" PRIMARY KEY("limit_id","ticket_type_id")
);
--> statement-breakpoint
ALTER TABLE "order_line" ADD COLUMN "extra_id" uuid;--> statement-breakpoint
ALTER TABLE "order_line" ADD COLUMN "family_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket" ADD COLUMN "family_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "early_price_cents" integer;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "early_zone_prices" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "early_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "early_quantity" integer;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "persons" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "extra" ADD CONSTRAINT "extra_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_item" ADD CONSTRAINT "extra_item_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_item" ADD CONSTRAINT "extra_item_handed_out_by_user_id_user_id_fk" FOREIGN KEY ("handed_out_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_limit" ADD CONSTRAINT "ticket_limit_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_limit_type" ADD CONSTRAINT "ticket_limit_type_limit_id_ticket_limit_id_fk" FOREIGN KEY ("limit_id") REFERENCES "public"."ticket_limit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_limit_type" ADD CONSTRAINT "ticket_limit_type_ticket_type_id_ticket_type_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extra_event_idx" ON "extra" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "extra_item_order_line_idx" ON "extra_item" USING btree ("order_line_id");--> statement-breakpoint
CREATE INDEX "ticket_limit_event_idx" ON "ticket_limit" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "ticket_limit_type_ticket_type_idx" ON "ticket_limit_type" USING btree ("ticket_type_id");--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_extra_id_extra_id_fk" FOREIGN KEY ("extra_id") REFERENCES "public"."extra"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_line_extra_idx" ON "order_line" USING btree ("extra_id");--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_extra" CHECK (("order_line"."kind" = 'product') = ("order_line"."extra_id" is not null));--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_persons" CHECK ("ticket_type"."persons" > 0);--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_early" CHECK (case when "ticket_type"."early_price_cents" is null then "ticket_type"."early_until" is null and "ticket_type"."early_quantity" is null
        else "ticket_type"."early_price_cents" > 0 and "ticket_type"."early_price_cents" < "ticket_type"."price_cents" and ("ticket_type"."early_until" is not null or "ticket_type"."early_quantity" is not null) and coalesce("ticket_type"."early_quantity", 1) > 0 end);