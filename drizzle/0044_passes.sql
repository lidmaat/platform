CREATE TYPE "public"."pass_sale" AS ENUM('first_date', 'last_date');--> statement-breakpoint
CREATE TYPE "public"."pass_scan" AS ENUM('once', 'per_day', 'per_date');--> statement-breakpoint
ALTER TYPE "public"."check_in_result" ADD VALUE 'reentry';--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "pass_scan" "pass_scan";--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "pass_sale_until" "pass_sale" DEFAULT 'first_date' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "reentry" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "order_line_ticket_type_idx" ON "order_line" USING btree ("ticket_type_id");--> statement-breakpoint
CREATE INDEX "ticket_ticket_type_idx" ON "ticket" USING btree ("ticket_type_id");--> statement-breakpoint
ALTER TABLE "ticket_type" ADD CONSTRAINT "ticket_type_pass_dates" CHECK ("ticket_type"."pass_scan" is null or not "ticket_type"."all_dates");