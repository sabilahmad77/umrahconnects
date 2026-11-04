-- A provider retry must never be acknowledged merely because another delivery
-- inserted its deduplication row. The token and expiry form an atomic processing
-- lease: one worker owns the event, concurrent deliveries receive a retryable
-- error, and a delivery abandoned by a crashed worker can be reclaimed.
ALTER TABLE "plugin_finance"."payment_webhook_events"
  ADD COLUMN "processing_token" VARCHAR(64),
  ADD COLUMN "processing_expires_at" TIMESTAMPTZ,
  ADD COLUMN "attempt_count" INTEGER NOT NULL DEFAULT 0;
