-- An approved organization's change to its verified details (name, country, licence, regulator)
-- waits for the platform's review as a verification record of its own. Until it is approved, the
-- organization keeps the approved details.
ALTER TABLE "core"."tenant_kyc"
  ADD COLUMN "requested_changes" JSONB,
  ADD COLUMN "requested_by" UUID;

-- One undecided change per organization, whatever is clicked twice or by two administrators.
CREATE UNIQUE INDEX "tenant_kyc_one_open_change" ON "core"."tenant_kyc" ("tenant_id")
  WHERE "requested_changes" IS NOT NULL AND "verified_at" IS NULL AND "rejection_reason" IS NULL;
