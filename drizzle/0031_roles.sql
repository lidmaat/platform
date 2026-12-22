CREATE TABLE "role" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"key" text,
	"name" jsonb NOT NULL,
	"permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "role_id" uuid;--> statement-breakpoint
ALTER TABLE "staff_invite" ADD COLUMN "role_id" uuid;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invite" ADD CONSTRAINT "staff_invite_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- The starting roles (src/core/security/permissions.ts STARTING_ROLES), with the permissions the fixed roles had.
-- The admin's list is not read: that role has every permission.
INSERT INTO "role" ("key", "name", "permissions") VALUES
	('admin', '{"nl": "Beheerder", "en": "Administrator"}', '{events.manage,venues.manage,orders.view,orders.create,orders.refund,reports.view,tickets.scan,settings.manage,staff.manage,roles.manage,audit.view,audit.ips,api.docs}'),
	('board', '{"nl": "Bestuur", "en": "Board"}', '{orders.view,reports.view,audit.view}'),
	('box_office', '{"nl": "Kassa", "en": "Box office"}', '{orders.view,orders.create,tickets.scan}'),
	('scanner', '{"nl": "Scanner", "en": "Scanner"}', '{tickets.scan}');--> statement-breakpoint
UPDATE "staff" SET "role_id" = "role"."id" FROM "role" WHERE "role"."key" = "staff"."role"::text;--> statement-breakpoint
UPDATE "staff_invite" SET "role_id" = "role"."id" FROM "role" WHERE "role"."key" = "staff_invite"."role"::text;
