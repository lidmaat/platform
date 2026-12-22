ALTER TYPE "public"."file_purpose" ADD VALUE 'icon';--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "icon_file_id" uuid;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "icon_dark_file_id" uuid;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_icon_file_id_file_id_fk" FOREIGN KEY ("icon_file_id") REFERENCES "public"."file"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_icon_dark_file_id_file_id_fk" FOREIGN KEY ("icon_dark_file_id") REFERENCES "public"."file"("id") ON DELETE no action ON UPDATE no action;