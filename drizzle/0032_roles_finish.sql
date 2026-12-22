ALTER TABLE "staff" DROP CONSTRAINT "staff_owner_is_admin";--> statement-breakpoint
ALTER TABLE "staff" ALTER COLUMN "role_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_invite" ALTER COLUMN "role_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "staff_invite" DROP COLUMN "role";--> statement-breakpoint
DROP TYPE "public"."staff_role";