ALTER TYPE "public"."check_in_result" ADD VALUE 'outside_hours';--> statement-breakpoint
CREATE TABLE "ticket_type_performance" (
	"ticket_type_id" uuid NOT NULL,
	"performance_id" uuid NOT NULL,
	"entry_from" text,
	"entry_until" text,
	CONSTRAINT "ticket_type_performance_ticket_type_id_performance_id_pk" PRIMARY KEY("ticket_type_id","performance_id"),
	CONSTRAINT "ticket_type_performance_times" CHECK (coalesce("ticket_type_performance"."entry_from", '00:00') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and coalesce("ticket_type_performance"."entry_until", '00:00') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "all_dates" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_type_performance" ADD CONSTRAINT "ticket_type_performance_ticket_type_id_ticket_type_id_fk" FOREIGN KEY ("ticket_type_id") REFERENCES "public"."ticket_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_type_performance" ADD CONSTRAINT "ticket_type_performance_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_type_performance_performance_idx" ON "ticket_type_performance" USING btree ("performance_id");