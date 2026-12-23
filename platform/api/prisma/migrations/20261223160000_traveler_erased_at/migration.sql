-- When an archived traveler record was permanently erased. The row stays, without personal
-- data, so bookings and invoices that count it still add up.
ALTER TABLE "plugin_crm"."pilgrims" ADD COLUMN "erased_at" TIMESTAMPTZ;
