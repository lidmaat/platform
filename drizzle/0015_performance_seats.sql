CREATE TYPE "public"."seat_status" AS ENUM('available', 'held', 'sold', 'blocked');--> statement-breakpoint
CREATE TABLE "performance_seat" (
	"performance_id" uuid NOT NULL,
	"seat_id" uuid NOT NULL,
	"status" "seat_status" DEFAULT 'available' NOT NULL,
	"block_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_seat_performance_id_seat_id_pk" PRIMARY KEY("performance_id","seat_id")
);
--> statement-breakpoint
CREATE TABLE "seat" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"seating_plan_version_id" uuid NOT NULL,
	"seat_key" text NOT NULL,
	"section_key" text NOT NULL,
	"group_kind" text NOT NULL,
	"group_label" text NOT NULL,
	"label" text NOT NULL,
	"zone_key" text,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"x" real NOT NULL,
	"y" real NOT NULL,
	"sort_order" integer NOT NULL,
	CONSTRAINT "seat_version_key_unique" UNIQUE("seating_plan_version_id","seat_key")
);
--> statement-breakpoint
ALTER TABLE "performance" ADD COLUMN "seating_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "performance" ADD COLUMN "seating_plan_version_id" uuid;--> statement-breakpoint
ALTER TABLE "seating_plan_version" ADD COLUMN "revision" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "performance_seat" ADD CONSTRAINT "performance_seat_performance_id_performance_id_fk" FOREIGN KEY ("performance_id") REFERENCES "public"."performance"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_seat" ADD CONSTRAINT "performance_seat_seat_id_seat_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seat"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat" ADD CONSTRAINT "seat_seating_plan_version_id_seating_plan_version_id_fk" FOREIGN KEY ("seating_plan_version_id") REFERENCES "public"."seating_plan_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "performance_seat_status_idx" ON "performance_seat" USING btree ("performance_id","status");--> statement-breakpoint
ALTER TABLE "performance" ADD CONSTRAINT "performance_seating_plan_id_seating_plan_id_fk" FOREIGN KEY ("seating_plan_id") REFERENCES "public"."seating_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance" ADD CONSTRAINT "performance_seating_plan_version_id_seating_plan_version_id_fk" FOREIGN KEY ("seating_plan_version_id") REFERENCES "public"."seating_plan_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "performance_seating_plan_idx" ON "performance" USING btree ("seating_plan_id");--> statement-breakpoint
ALTER TABLE "performance" ADD CONSTRAINT "performance_version_needs_plan" CHECK ("performance"."seating_plan_version_id" is null or "performance"."seating_plan_id" is not null);