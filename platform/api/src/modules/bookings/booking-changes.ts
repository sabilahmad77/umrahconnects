import { NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { lockRows } from '../../common/row-lock';
import { findOwned } from '../../common/tenant-scope';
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
export async function addBookingTraveler(prisma: PrismaClient, tenantId: string, bookingId: string, pilgrimId: string) {
  await findOwned(prisma.booking, bookingId, tenantId, 'Booking', {}, { id: true });
  await findOwned(prisma.pilgrim, pilgrimId, tenantId, 'Pilgrim', { deletedAt: null }, { id: true });
  return changeBooking(prisma, tenantId, bookingId, async (tx, current) => {
    const existing = await tx.bookingPilgrim.findFirst({ where: { bookingId, pilgrimId } });
    if (existing) return existing;
    assertBookingOpen(current.status);
    // Naming somebody the booking already counts takes no further seat.
    const listed = current.pilgrims.length;
    const more = bookingSeats(current.travelerCount, listed + 1) - bookingSeats(current.travelerCount, listed);
    if (current.packageId && more > 0) await claimPackageSeats(tx, tenantId, current.packageId, more);
    return tx.bookingPilgrim.create({ data: { tenantId, bookingId, pilgrimId } });
  });
}
