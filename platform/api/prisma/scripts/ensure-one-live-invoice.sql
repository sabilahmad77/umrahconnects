-- Run after `prisma migrate deploy`, as the database owner:
--   psql -X -v ON_ERROR_STOP=1 -f prisma/scripts/ensure-one-live-invoice.sql
--
-- Migration 20261222000000 leaves out its unique index when a booking already has two live
-- customer invoices, and Prisma does not show its warning. This creates the index if it is
-- missing, or fails and names the bookings to put right first. Repeating it is harmless.
DO $$
DECLARE duplicates text;
BEGIN
  IF row_security_active('plugin_finance.invoices') THEN
    RAISE EXCEPTION 'Run this as a superuser or a BYPASSRLS owner: % cannot see every invoice', current_user;
  END IF;

  SELECT string_agg(format('booking %s: %s', booking_id, refs), E'\n') INTO duplicates
    FROM (
      SELECT booking_id, string_agg(invoice_ref, ', ' ORDER BY created_at) AS refs
        FROM plugin_finance.invoices
       WHERE booking_id IS NOT NULL AND type = 'CUSTOMER' AND status NOT IN ('VOID', 'CANCELLED')
       GROUP BY tenant_id, booking_id
      HAVING count(*) > 1
    ) d;
  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION E'These bookings have more than one live customer invoice. Void the extra ones, then run this again.\n%', duplicates;
  END IF;

  CREATE UNIQUE INDEX IF NOT EXISTS "invoices_one_live_customer_per_booking"
    ON "plugin_finance"."invoices"("tenant_id", "booking_id")
    WHERE "booking_id" IS NOT NULL AND "type" = 'CUSTOMER' AND "status" NOT IN ('VOID', 'CANCELLED');
END $$;
