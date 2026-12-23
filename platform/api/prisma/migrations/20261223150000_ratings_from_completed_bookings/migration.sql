-- A seller's score counts ratings of completed bookings only, one per booking. A rating names the
-- booking it is for; one that names none stays stored and is left out of the score.
ALTER TABLE "marketplace"."vendor_ratings" ADD COLUMN "booking_id" UUID;

-- Earlier ratings were kept per person ("user:<id>"). Those whose author has a completed booking
-- with that seller are attached to the latest one.
UPDATE "marketplace"."vendor_ratings" r
   SET "booking_id" = b."id"
  FROM (
    SELECT DISTINCT ON (r2."id") r2."id" AS rating_id, lb."id"
      FROM "marketplace"."vendor_ratings" r2
      JOIN "marketplace"."listings" l ON l."vendor_id" = r2."vendor_id"
      JOIN "marketplace"."listing_bookings" lb ON lb."listing_id" = l."id"
     WHERE lb."status" = 'COMPLETED'
       AND r2."booking_ref" = 'user:' || lb."customer_user_id"::text
     ORDER BY r2."id", lb."created_at" DESC, lb."id"
  ) b
 WHERE r."id" = b.rating_id
   -- The same person rating from two organizations still gets one rating per booking.
   AND NOT EXISTS (
     SELECT 1 FROM "marketplace"."vendor_ratings" o
      WHERE o."vendor_id" = r."vendor_id" AND o."booking_ref" = r."booking_ref"
        AND (o."created_at", o."id") > (r."created_at", r."id"));

UPDATE "marketplace"."vendor_ratings" SET "is_verified" = ("booking_id" IS NOT NULL);

CREATE UNIQUE INDEX "vendor_ratings_booking_id_key" ON "marketplace"."vendor_ratings" ("booking_id");
ALTER TABLE "marketplace"."vendor_ratings" ADD CONSTRAINT "vendor_ratings_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "marketplace"."listing_bookings" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Stored scores follow the same rule; a seller with no counted rating has no score.
UPDATE "marketplace"."vendors" v
   SET "rating" = s.rating, "rating_count" = s.n
  FROM (
    SELECT v2."id", round(avg(r."score"), 2) AS rating, count(r."id")::int AS n
      FROM "marketplace"."vendors" v2
      LEFT JOIN "marketplace"."vendor_ratings" r ON r."vendor_id" = v2."id" AND r."booking_id" IS NOT NULL
     GROUP BY v2."id"
  ) s
 WHERE s."id" = v."id" AND (v."rating" IS DISTINCT FROM s.rating OR v."rating_count" <> s.n);
