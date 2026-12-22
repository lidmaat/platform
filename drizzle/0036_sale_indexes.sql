DROP INDEX "order_line_performance_idx";--> statement-breakpoint
DROP INDEX "performance_seat_status_idx";--> statement-breakpoint
CREATE INDEX "order_line_performance_seat_idx" ON "order_line" USING btree ("performance_id","seat_id");--> statement-breakpoint
CREATE INDEX "performance_seat_status_idx" ON "performance_seat" USING btree ("performance_id","status","hold_expires_at");