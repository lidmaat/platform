ALTER TABLE "order_line" ADD COLUMN "attendee_names" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_type" ADD COLUMN "buyer_can_rename" boolean DEFAULT false NOT NULL;