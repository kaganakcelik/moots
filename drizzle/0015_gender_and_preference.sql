ALTER TABLE "requests" ADD COLUMN "only_gender" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gender" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gender_preference" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gender_poll_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gender_poll_choice" text;