ALTER TABLE "invites" ADD COLUMN "self_joined" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "offered_game_ids" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "offered_games_at" timestamp with time zone;