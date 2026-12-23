-- When the requester accepted this offer after being told that their contact details go to the provider.
-- Offers accepted before that notice existed stay NULL, and nothing is shown for them.
ALTER TABLE "marketplace"."request_offers" ADD COLUMN "contact_shared_at" TIMESTAMPTZ;
