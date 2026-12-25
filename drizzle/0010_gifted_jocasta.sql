ALTER TABLE "support_ticket" ADD COLUMN "reply" text;--> statement-breakpoint
ALTER TABLE "support_ticket" ADD COLUMN "replied_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_ticket" ADD COLUMN "replied_by" text;