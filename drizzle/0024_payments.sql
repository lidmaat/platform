CREATE TYPE "public"."payment_provider" AS ENUM('bancontact_pay', 'mollie', 'stripe', 'bank_transfer', 'cash', 'card_terminal', 'free', 'test');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('open', 'pending', 'paid', 'failed', 'expired', 'cancelled');--> statement-breakpoint
CREATE TABLE "payment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"method" text,
	"checkout_url" text,
	"qr_payload" text,
	"expires_at" timestamp with time zone,
	"provider_payment_id" text,
	"amount_cents" integer NOT NULL,
	"status" "payment_status" DEFAULT 'open' NOT NULL,
	"paid_at" timestamp with time zone,
	"provider_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_amount" CHECK ("payment"."amount_cents" > 0),
	CONSTRAINT "payment_paid_at" CHECK (("payment"."status" = 'paid') = ("payment"."paid_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "webhook_event" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"external_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_order_idx" ON "payment" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_provider_payment_unique" ON "payment" USING btree ("provider","provider_payment_id") WHERE "payment"."provider_payment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_event_unique" ON "webhook_event" USING btree ("provider","external_id");