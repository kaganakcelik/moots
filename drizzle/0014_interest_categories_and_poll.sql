ALTER TABLE "users" ADD COLUMN "interests_poll_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "poll_choices" jsonb;--> statement-breakpoint
-- Interests are now broad categories. Every stored activity becomes its
-- category (basketball -> sports, food -> hanging_out); duplicates collapse.
INSERT INTO "user_interests" ("user_id", "activity")
SELECT DISTINCT "user_id", CASE
    WHEN "activity" IN ('basketball', 'pickleball', 'tennis', 'volleyball', 'sand_volleyball', 'soccer', 'flag_football', 'ultimate_frisbee', 'spikeball', 'badminton', 'table_tennis', 'racquetball', 'softball', 'gym', 'running', 'climbing', 'swimming', 'cycling', 'yoga', 'martial_arts', 'dance', 'hiking', 'golf', 'disc_golf', 'paddling', 'skating') THEN 'sports'
    WHEN "activity" IN ('studying') THEN 'studying'
    WHEN "activity" IN ('food', 'coffee', 'board_games', 'chess', 'video_games', 'poker', 'live_music', 'watching_sports') THEN 'hanging_out'
    ELSE 'other'
  END
FROM "user_interests"
WHERE "activity" NOT IN ('sports', 'hanging_out', 'studying', 'other')
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "user_interests" WHERE "activity" NOT IN ('sports', 'hanging_out', 'studying', 'other');--> statement-breakpoint
-- Anyone with typed extras has the other category too.
INSERT INTO "user_interests" ("user_id", "activity")
SELECT DISTINCT "user_id", 'other' FROM "user_other_interests"
ON CONFLICT DO NOTHING;
