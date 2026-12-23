-- Money a payer's bank took back through lost disputes. A dispute can cover part of a payment,
-- and a payment can be disputed more than once, so this is a running total like refunded_cents.
-- Net received = amount_cents - refunded_cents - chargeback_cents.
ALTER TABLE "plugin_finance"."payments" ADD COLUMN "chargeback_cents" BIGINT NOT NULL DEFAULT 0;

-- Disputes lost before this column existed took everything that had not been refunded.
-- As the owner this must see every row (docs/control-tower/RLS.md: superuser or BYPASSRLS).
UPDATE "plugin_finance"."payments"
   SET "chargeback_cents" = GREATEST("amount_cents" - "refunded_cents", 0)
 WHERE "status" = 'DISPUTED' AND "gateway_status" = 'DISPUTE_LOST' AND "paid_at" IS NOT NULL;

-- Removing a deleted person's details at the payment provider is retried until it is done.
ALTER TABLE "plugin_finance"."payment_customers"
  ADD COLUMN "redacted_at" TIMESTAMPTZ,
  ADD COLUMN "redaction_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "redaction_next_at" TIMESTAMPTZ;
