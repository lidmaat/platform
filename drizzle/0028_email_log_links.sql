ALTER TABLE "email_log" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "email_log" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "email_log" ADD COLUMN "resent_from_id" uuid;--> statement-breakpoint
ALTER TABLE "email_log" ADD COLUMN "sent_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "email_log" ADD COLUMN "preview_data" jsonb;--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_resent_from_id_email_log_id_fk" FOREIGN KEY ("resent_from_id") REFERENCES "public"."email_log"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_sent_by_user_id_user_id_fk" FOREIGN KEY ("sent_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_log_order_idx" ON "email_log" USING btree ("order_id") WHERE "email_log"."order_id" is not null;--> statement-breakpoint
CREATE INDEX "email_log_user_idx" ON "email_log" USING btree ("user_id") WHERE "email_log"."user_id" is not null;