-- Additive (auth-fix item 9). Which terms of service a user accepted, and when.
-- Null for accounts created before acceptance was recorded; the server sets both at sign-up.
ALTER TABLE "core"."users"
  ADD COLUMN "terms_accepted_at" TIMESTAMPTZ,
  ADD COLUMN "terms_version" VARCHAR(40);
