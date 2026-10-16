ALTER TABLE "requests" ADD COLUMN "custom_activity" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "interest_labels" jsonb DEFAULT '[]'::jsonb NOT NULL;