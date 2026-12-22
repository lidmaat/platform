ALTER TABLE "event" ADD COLUMN "name_card" jsonb;--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "name_card_file_id" uuid;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_name_card_file_id_file_id_fk" FOREIGN KEY ("name_card_file_id") REFERENCES "public"."file"("id") ON DELETE no action ON UPDATE no action;