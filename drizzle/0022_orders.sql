CREATE TYPE "public"."order_channel" AS ENUM('online', 'box_office', 'admin');--> statement-breakpoint
CREATE TYPE "public"."order_line_kind" AS ENUM('ticket', 'product', 'membership_fee', 'donation', 'fee');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('cart', 'pending_payment', 'confirmed', 'expired', 'cancelled');--> statement-breakpoint
CREATE TABLE "order" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"number" text,
	"status" "order_status" DEFAULT 'cart' NOT NULL,
	"channel" "order_channel" DEFAULT 'online' NOT NULL,
	"buyer_first_name" text,
	"buyer_last_name" text,
	"buyer_email" text,
	"buyer_phone" text,
	"locale" text DEFAULT 'nl' NOT NULL,
	"subtotal_cents" integer DEFAULT 0 NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer DEFAULT 0 NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"access_token_hash" text NOT NULL,
	"expires_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"internal_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_buyer_after_cart" CHECK ("order"."status" in ('cart', 'expired') or ("order"."buyer_first_name" is not null and "order"."buyer_last_name" is not null and "order"."buyer_email" is not null)),
	CONSTRAINT "order_amounts" CHECK ("order"."subtotal_cents" >= 0 and "order"."discount_cents" >= 0 and "order"."total_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_line" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" "order_line_kind" DEFAULT 'ticket' NOT NULL,
	"performance_id" uuid,
	"ticket_type_id" uuid,
	"seat_id" uuid,
	"description" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"vat_rate" numeric(5, 2),
	"total_cents" integer NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_line_quantity" CHECK ("order_line"."quantity" > 0 and ("order_line"."seat_id" is null or "order_line"."quantity" = 1)),
	CONSTRAINT "order_line_amounts" CHECK ("order_line"."unit_price_cents" >= 0 and "order_line"."discount_cents" >= 0 and "order_line"."total_cents" >= 0),
	CONSTRAINT "order_line_ticket_needs_performance" CHECK ("order_line"."kind" <> 'ticket' or "order_line"."performance_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "performance_seat" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "performance_seat" ADD COLUMN "hold_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_ticket_type_id_ticket_type_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_line" ADD CONSTRAINT "order_line_seat_id_seat_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seat"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_access_token_hash_unique" ON "order" USING btree ("access_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "order_number_unique" ON "order" USING btree ("number");--> statement-breakpoint
CREATE INDEX "order_status_expires_idx" ON "order" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "order_line_order_idx" ON "order_line" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_line_performance_idx" ON "order_line" USING btree ("performance_id");--> statement-breakpoint
ALTER TABLE "performance_seat" ADD CONSTRAINT "performance_seat_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "performance_seat_order_idx" ON "performance_seat" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE "performance_seat" ADD CONSTRAINT "performance_seat_order" CHECK (("performance_seat"."status" in ('held', 'sold')) = ("performance_seat"."order_id" is not null));--> statement-breakpoint
ALTER TABLE "performance_seat" ADD CONSTRAINT "performance_seat_hold" CHECK (("performance_seat"."status" = 'held') = ("performance_seat"."hold_expires_at" is not null));