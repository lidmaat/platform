CREATE TYPE "public"."ticket_status" AS ENUM('valid', 'cancelled');--> statement-breakpoint
CREATE TABLE "sequence_counter" (
	"name" text PRIMARY KEY NOT NULL,
	"value" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_line_id" uuid NOT NULL,
	"performance_id" uuid NOT NULL,
	"ticket_type_id" uuid NOT NULL,
	"seat_id" uuid,
	"attendee_name" text,
	"status" "ticket_status" DEFAULT 'valid' NOT NULL,
	"code" text NOT NULL,
	"first_checked_in_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket" ADD CONSTRAINT "ticket_order_line_id_order_line_id_fk" FOREIGN KEY ("order_line_id") REFERENCES "public"."order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket" ADD CONSTRAINT "ticket_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket" ADD CONSTRAINT "ticket_ticket_type_id_ticket_type_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket" ADD CONSTRAINT "ticket_seat_id_seat_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seat"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_code_unique" ON "ticket" USING btree ("code");--> statement-breakpoint
CREATE INDEX "ticket_order_line_idx" ON "ticket" USING btree ("order_line_id");--> statement-breakpoint
CREATE INDEX "ticket_performance_idx" ON "ticket" USING btree ("performance_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_seat_valid_unique" ON "ticket" USING btree ("performance_id","seat_id") WHERE "ticket"."seat_id" is not null and "ticket"."status" = 'valid';