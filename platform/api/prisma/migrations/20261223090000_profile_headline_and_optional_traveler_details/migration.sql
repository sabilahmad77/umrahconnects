-- The profile headline people type in the app. It was accepted but had no column to live in.
ALTER TABLE "social"."social_accounts" ADD COLUMN "headline" VARCHAR(200);

-- Traveler details nobody has given yet stay empty. They used to be filled with made-up
-- values (male, Saudi, born 1990-01-01) that then looked real on visa applications.
-- Existing rows are untouched: a made-up value cannot be told apart from a real one.
ALTER TABLE "plugin_crm"."pilgrims"
  ALTER COLUMN "gender" DROP NOT NULL,
  ALTER COLUMN "date_of_birth" DROP NOT NULL,
  ALTER COLUMN "nationality" DROP NOT NULL,
  ALTER COLUMN "country" DROP NOT NULL;
