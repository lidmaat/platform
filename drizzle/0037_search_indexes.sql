-- Trigram indexes for the admin search. pg_trgm is a trusted extension: the database owner may create it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "order_number_trgm_idx" ON "order" USING gin ("number" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "order_buyer_email_trgm_idx" ON "order" USING gin ("buyer_email" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "order_buyer_name_trgm_idx" ON "order" USING gin (("buyer_first_name" || ' ' || "buyer_last_name") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "payment_needs_attention_idx" ON "payment" USING btree ("order_id") WHERE "payment"."provider_data"->>'needsAttention' = 'true';