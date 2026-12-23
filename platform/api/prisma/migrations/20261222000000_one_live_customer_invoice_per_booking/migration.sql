-- B6 (coordinator checklist, 2026-12 loop): at most one live customer invoice per booking.
--
-- `generateInvoice` and `POST /finance/invoices` with a bookingId now create a booking's
-- customer invoice under the booking's payment lock (`pay:booking:<id>`). This index is the
-- database's own guarantee behind that lock: a second live (not VOID or CANCELLED) CUSTOMER
-- invoice for the same booking cannot be stored, whatever path writes it. Supplier invoices
-- and credit notes for a booking are not limited.
--
-- Additive and safe on existing data: if some booking already has two live customer
-- invoices, the index is NOT created and a WARNING names the problem, so a deployment of
-- older data is not blocked. Find them with:
--
--   SELECT tenant_id, booking_id, array_agg(invoice_ref) FROM plugin_finance.invoices
--   WHERE booking_id IS NOT NULL AND type = 'CUSTOMER' AND status NOT IN ('VOID', 'CANCELLED')
--   GROUP BY tenant_id, booking_id HAVING count(*) > 1;
--
-- void the extras, then run the CREATE UNIQUE INDEX below by hand.
-- Prisma 5's diff ignores partial indexes, so this never shows up as drift.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "plugin_finance"."invoices"
    WHERE "booking_id" IS NOT NULL AND "type" = 'CUSTOMER' AND "status" NOT IN ('VOID', 'CANCELLED')
    GROUP BY "tenant_id", "booking_id"
    HAVING count(*) > 1
  ) THEN
    RAISE WARNING 'invoices_one_live_customer_per_booking was not created: some bookings have more than one live customer invoice (see migration 20261222000000)';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "invoices_one_live_customer_per_booking"
      ON "plugin_finance"."invoices"("tenant_id", "booking_id")
      WHERE "booking_id" IS NOT NULL AND "type" = 'CUSTOMER' AND "status" NOT IN ('VOID', 'CANCELLED');
  END IF;
END $$;
