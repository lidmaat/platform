CREATE TYPE "public"."check_in_direction" AS ENUM('in', 'out');--> statement-breakpoint
CREATE TYPE "public"."check_in_result" AS ENUM('ok', 'duplicate', 'invalid', 'wrong_performance', 'cancelled');--> statement-breakpoint
CREATE TABLE "check_in" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"performance_id" uuid NOT NULL,
	"user_id" uuid,
	"scanned_at" timestamp with time zone NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" "check_in_result" NOT NULL,
	"direction" "check_in_direction" DEFAULT 'in' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "check_in" ADD CONSTRAINT "check_in_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."ticket"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_in" ADD CONSTRAINT "check_in_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_in" ADD CONSTRAINT "check_in_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "check_in_performance_idx" ON "check_in" USING btree ("performance_id");--> statement-breakpoint
CREATE INDEX "check_in_ticket_idx" ON "check_in" USING btree ("ticket_id");