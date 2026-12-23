-- Additive. Emails about notices and receipts wait in the same list as account emails. `reference`
-- says which one: the notice, or the ledger row of the payment. Account emails have none (all zeros),
-- so a person still has at most one of each kind waiting.
ALTER TABLE "core"."waiting_emails" ADD COLUMN "reference" UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';
DROP INDEX "core"."waiting_emails_user_id_kind_key";
CREATE UNIQUE INDEX "waiting_emails_user_id_kind_reference_key" ON "core"."waiting_emails"("user_id", "kind", "reference");

-- News about a group somebody is in: added, removed, dates changed, cancelled.
ALTER TYPE "social"."NotificationType" ADD VALUE IF NOT EXISTS 'GROUP_UPDATE';
