-- Traveler documents become private uploads. A row without a storage key is an older web link,
-- kept until someone replaces it with a file.
ALTER TABLE "plugin_crm"."pilgrim_documents"
  ADD COLUMN "storage_key" TEXT,
  ADD COLUMN "driver" VARCHAR(20);
