ALTER TABLE "seating_plan" ADD COLUMN "seat_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seating_plan" ADD COLUMN "issue_count" integer DEFAULT 0 NOT NULL;