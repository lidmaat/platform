ALTER TABLE "seating_plan_version" ADD CONSTRAINT "seating_plan_version_plan_id_unique" UNIQUE("seating_plan_id","id");--> statement-breakpoint
ALTER TABLE "performance" DROP CONSTRAINT "performance_seating_plan_version_id_seating_plan_version_id_fk";
--> statement-breakpoint
ALTER TABLE "performance" ADD CONSTRAINT "performance_seating_plan_version_fk" FOREIGN KEY ("seating_plan_id","seating_plan_version_id") REFERENCES "public"."seating_plan_version"("seating_plan_id","id") ON DELETE no action ON UPDATE no action;
