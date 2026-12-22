CREATE TABLE "venue" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"address" jsonb,
	"notes" text,
	"default_capacity" integer,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "venue_capacity_positive" CHECK ("venue"."default_capacity" is null or "venue"."default_capacity" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "venue_name_unique" ON "venue" USING btree (lower("name")) WHERE "venue"."archived_at" is null;