import { NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { lockRows } from '../../common/row-lock';
import { findOwned } from '../../common/tenant-scope';
import type { NotificationsService } from '../notifications/notifications.service';
import { assertBookingOpen } from '../groups/group-enrolment';
import { bookingSeats, claimPackageSeats } from './package-seats';

type Tx = Prisma.TransactionClient;
type CurrentBooking = Prisma.BookingGetPayload<{ include: { pilgrims: { select: { pilgrimId: true } } } }>;

/** Changes one booking on its locked, current state: a cancellation that landed first is seen. */
export function changeBooking<T>(
  prisma: PrismaClient, tenantId: string, id: string, change: (tx: Tx, current: CurrentBooking) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockRows(tx, 'booking', [id]);
    const current = await tx.booking.findFirst({ where: { id, tenantId }, include: { pilgrims: { select: { pilgrimId: true } } } });
    if (!current) throw new NotFoundException('Booking not found');
    return change(tx, current);
  });
}

/** Lists a traveler on a booking. The booking page and the traveler page both use this, so both keep to the seats left. */
export async function addBookingTraveler(
  prisma: PrismaClient, notifications: NotificationsService, tenantId: string, bookingId: string, pilgrimId: string, actorUserId?: string,
) {
  await findOwned(prisma.booking, bookingId, tenantId, 'Booking', {}, { id: true });
  await findOwned(prisma.pilgrim, pilgrimId, tenantId, 'Pilgrim', { deletedAt: null }, { id: true });
  let announce = false;
  const listing = await changeBooking(prisma, tenantId, bookingId, async (tx, current) => {
    const existing = await tx.bookingPilgrim.findFirst({ where: { bookingId, pilgrimId } });
    if (existing) return existing;
    assertBookingOpen(current.status);
    // Naming somebody the booking already counts takes no further seat.
    const listed = current.pilgrims.length;
    const more = bookingSeats(current.travelerCount, listed + 1) - bookingSeats(current.travelerCount, listed);
    if (current.packageId && more > 0) await claimPackageSeats(tx, tenantId, current.packageId, more);
    announce = current.status !== 'DRAFT';
    return tx.bookingPilgrim.create({ data: { tenantId, bookingId, pilgrimId } });
  });
  if (announce) await announceListing(notifications, tenantId, pilgrimId, true, actorUserId);
  return listing;
}

/** Tells the traveler, when their account is linked, that they are on a booking now or no longer. */
export function announceListing(notifications: NotificationsService, tenantId: string, pilgrimId: string, added: boolean, actorUserId?: string) {
  return notifications.notifyLinkedTravelers(tenantId, [pilgrimId], {
    actorUserId, type: 'BOOKING_STATUS', link: '/travel-plan', email: 'booking-changed',
    title: added ? 'You were added to a trip booking' : 'You were removed from a trip booking',
    body: added ? 'Open your travel plan to see the details.' : 'Contact your travel organizer if you did not expect this.',
  });
}
