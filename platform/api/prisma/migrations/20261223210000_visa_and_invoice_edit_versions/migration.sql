-- Visa applications and invoices get the version other records already have (see
-- 20261223171000_edit_versions_and_booking_travelers): an edit based on an older one is refused.
ALTER TABLE "plugin_visa"."visa_applications" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_finance"."invoices" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
