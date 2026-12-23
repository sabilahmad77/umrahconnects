import { Prisma } from '@prisma/client';

const TABLES = {
  booking: 'plugin_booking.bookings',
  package: 'plugin_booking.packages',
  hotel: 'plugin_hotel.hotels',
  room: 'plugin_hotel.rooms',
  hotelBooking: 'plugin_hotel.hotel_bookings',
  allotment: 'plugin_hotel.allotments',
  vehicle: 'plugin_transport.vehicles',
  driver: 'plugin_transport.drivers',
  route: 'plugin_transport.transport_routes',
  trip: 'plugin_transport.transport_assignments',
  group: 'plugin_group_ops.trip_groups',
} as const;

/**
 * Locks rows until the transaction ends, so a rule checked afterwards still holds when the
 * change is written. Read the rows again AFTER the lock: what was read before may be old.
 *
 * Rows of one table are locked in id order. Across tables keep to this order, or two requests
 * can wait for each other: booking, package, group; hotel, room, hotel booking, allotment;
 * vehicle, driver, route, trip.
 */
export async function lockRows(
  tx: Prisma.TransactionClient,
  table: keyof typeof TABLES,
  ids: (string | null | undefined)[],
  mode: 'NO KEY UPDATE' | 'SHARE' = 'NO KEY UPDATE',
) {
  const unique = [...new Set(ids.filter(Boolean))] as string[];
  if (!unique.length) return;
  await tx.$queryRaw`SELECT id FROM ${Prisma.raw(TABLES[table])} WHERE id = ANY(${unique}::uuid[]) ORDER BY id FOR ${Prisma.raw(mode)}`;
}
