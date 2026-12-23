-- What the provider really captured on a payment held because that differs from its record
-- (gateway_status AMOUNT_MISMATCH). This, not amount_cents, is what can be refunded.
ALTER TABLE "plugin_finance"."payments"
  ADD COLUMN "captured_cents" BIGINT,
  ADD COLUMN "captured_currency" CHAR(3);

-- As the owner the updates below must see every row (docs/control-tower/RLS.md: superuser or
-- BYPASSRLS). The API compares currencies without regard to case, so a row that is missed is
-- still counted correctly.
UPDATE "plugin_finance"."payments" p
   SET "captured_cents" = t."amount_cents", "captured_currency" = upper(t."currency")
  FROM (
    SELECT DISTINCT ON ("payment_id") "payment_id", "amount_cents", "currency"
      FROM "plugin_finance"."payment_transactions"
     WHERE "type" = 'AMOUNT_MISMATCH' AND "amount_cents" > 0
     ORDER BY "payment_id", "created_at" DESC
  ) t
 WHERE t."payment_id" = p."id" AND p."gateway_status" = 'AMOUNT_MISMATCH';

-- Currency codes used to be stored as they were typed; every write now stores them in capitals.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'plugin_booking.bookings', 'plugin_booking.booking_pilgrims', 'plugin_booking.packages',
    'plugin_finance.invoices', 'plugin_finance.payments',
    'marketplace.listings', 'marketplace.listing_bookings', 'marketplace.quotes',
    'marketplace.marketplace_requests', 'marketplace.request_offers',
    'plugin_visa.visa_applications'
  ] LOOP
    EXECUTE format('UPDATE %s SET "currency" = upper("currency") WHERE "currency" <> upper("currency")', t::regclass);
  END LOOP;
END $$;
