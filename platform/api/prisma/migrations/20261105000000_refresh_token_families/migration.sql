-- Additive. Each existing token becomes its own family (the volatile default gives every row its own id).
ALTER TABLE "core"."refresh_tokens"
  ADD COLUMN "rotated_at" TIMESTAMPTZ,
  ADD COLUMN "family_id" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE INDEX "refresh_tokens_family_id_idx" ON "core"."refresh_tokens"("family_id");
