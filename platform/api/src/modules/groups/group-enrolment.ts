import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { findOwned } from '../../common/tenant-scope';

/** A booking in one of these states is history: who travels, on what and with whom is settled. */
export const CLOSED_BOOKING_STATUSES = ['CANCELLED', 'COMPLETED', 'REFUNDED'];

export function assertBookingOpen(status: string) {
  if (CLOSED_BOOKING_STATUSES.includes(status)) {
    throw new ConflictException(`This booking is ${status.toLowerCase()} and can no longer be changed`);
  }
}

/** A cancelled booking (or one refunded after it was cancelled) has already given its place back. */
const RELEASED_BOOKING_STATUSES = ['CANCELLED', 'REFUNDED'];

/** Gives back the place a booking held in a group; the counter never goes below zero. */
export async function releaseGroupPlace(tx: Prisma.TransactionClient, tenantId: string, groupId: string | null) {
  if (!groupId) return;
  await tx.tripGroup.updateMany({
    where: { id: groupId, tenantId, enrolledCount: { gt: 0 } },
    data: { enrolledCount: { decrement: 1 } },
  });
}

/**
 * Puts a booking in a group (or in none) and moves its place with it: the group it leaves
 * gives one back, the group it joins takes one. Both screens that link a booking to a group
 * use this, so the counts agree whichever one was used. Ids are checked for the organization.
 */
export async function moveBookingToGroup(prisma: PrismaClient, tenantId: string, bookingId: string, groupId: string | null) {
  await findOwned(prisma.booking, bookingId, tenantId, 'Booking', {}, { id: true });
  if (groupId) await findOwned(prisma.tripGroup, groupId, tenantId, 'Group', {}, { id: true });
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM plugin_booking.bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const booking = await tx.booking.findFirst({ where: { id: bookingId, tenantId } });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.groupId === groupId) return booking;
    // A closed booking may still be taken out of a group, never put in one.
    if (groupId) assertBookingOpen(booking.status);
    if (!RELEASED_BOOKING_STATUSES.includes(booking.status)) await releaseGroupPlace(tx, tenantId, booking.groupId);
    if (groupId) await tx.tripGroup.update({ where: { id: groupId }, data: { enrolledCount: { increment: 1 } } });
    return tx.booking.update({ where: { id: bookingId }, data: { groupId } });
  });
}
