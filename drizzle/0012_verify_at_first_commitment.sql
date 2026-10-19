ALTER TABLE "users" ADD COLUMN "held_action" jsonb;--> statement-breakpoint
-- Email is no longer a signup step. People who stopped at it are signed up
-- now, with no interests yet, so they can be invited straight away.
UPDATE "users" SET "onboarding_step" = 'active' WHERE "onboarding_step" IN ('awaiting_email', 'awaiting_verification');
