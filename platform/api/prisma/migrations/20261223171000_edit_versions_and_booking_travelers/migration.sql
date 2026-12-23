-- row_version goes up with every edit, so a form opened before somebody else's edit is refused
-- instead of replacing it. bookings and pilgrims already have the column.
ALTER TABLE "plugin_booking"."packages" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_hotel"."hotels" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_hotel"."room_types" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_hotel"."rooms" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_hotel"."hotel_bookings" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_hotel"."allotments" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_transport"."vehicles" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_transport"."drivers" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_transport"."transport_routes" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_transport"."transport_assignments" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "plugin_group_ops"."trip_groups" ADD COLUMN "row_version" INTEGER NOT NULL DEFAULT 1;

-- How many people a booking is for. Empty on older bookings: those count the travelers listed.
ALTER TABLE "plugin_booking"."bookings" ADD COLUMN "traveler_count" INTEGER;
