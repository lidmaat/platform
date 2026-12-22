ALTER TABLE "staff" ADD COLUMN "is_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_one_owner" ON "staff" USING btree ("is_owner") WHERE "staff"."is_owner";--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_owner_is_admin" CHECK (NOT "staff"."is_owner" OR "staff"."role" = 'admin');--> statement-breakpoint
-- Existing instances: the admin who has been one the longest becomes the owner.
UPDATE "staff" SET "is_owner" = true WHERE "id" = (SELECT "id" FROM "staff" WHERE "role" = 'admin' ORDER BY "created_at", "id" LIMIT 1);
