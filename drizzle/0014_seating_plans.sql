CREATE TABLE "seating_plan" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"venue_id" uuid NOT NULL,
	"name" text NOT NULL,
	"draft_layout" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seating_plan_version" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"seating_plan_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"layout" jsonb NOT NULL,
	"seat_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seating_plan_version_unique" UNIQUE("seating_plan_id","version")
);
--> statement-breakpoint
ALTER TABLE "seating_plan" ADD CONSTRAINT "seating_plan_venue_id_venue_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seating_plan_version" ADD CONSTRAINT "seating_plan_version_seating_plan_id_seating_plan_id_fk" FOREIGN KEY ("seating_plan_id") REFERENCES "public"."seating_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "seating_plan_venue_idx" ON "seating_plan" USING btree ("venue_id");