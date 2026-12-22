-- Events from step 4a have no description yet (NULL).
UPDATE "event" SET "description" = '{}'::jsonb WHERE "description" IS NULL;--> statement-breakpoint
ALTER TABLE "event" ALTER COLUMN "description" SET DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "event" ALTER COLUMN "description" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "description_file_ids" uuid[] DEFAULT '{}' NOT NULL;