CREATE TABLE "season" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" jsonb NOT NULL,
	"slug" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "season_slug_unique" UNIQUE("slug"),
	CONSTRAINT "season_dates" CHECK ("season"."ends_on" >= "season"."starts_on")
);
