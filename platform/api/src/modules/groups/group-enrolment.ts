import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { NEXT_VERSION } from '../../common/edit-version';
import type { NotificationsService } from '../notifications/notifications.service';
import { lockRows } from '../../common/row-lock';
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

/** A finished or called-off trip takes no new people. */
export const CLOSED_GROUP_STATUSES = ['COMPLETED', 'CANCELLED'];

/**
 * Takes one place in a group for whoever is added: a member, an invited person or a booking.
 * The update is conditional, so two people can never both get the last place.
 */
export async function takeGroupPlace(tx: Prisma.TransactionClient, groupId: string) {
  const place = await tx.tripGroup.updateMany({
    where: {
      id: groupId,
      status: { notIn: CLOSED_GROUP_STATUSES },
      OR: [{ capacity: { lte: 0 } }, { enrolledCount: { lt: tx.tripGroup.fields.capacity } }],
    },
    data: { enrolledCount: { increment: 1 } },
  });
  if (place.count) return;
  const group = await tx.tripGroup.findUnique({ where: { id: groupId }, select: { status: true } });
  if (!group) throw new NotFoundException('Group not found');
  throw new ConflictException(
    CLOSED_GROUP_STATUSES.includes(group.status)
      ? 'This trip is over or cancelled, so nobody can join it.'
      : 'This group is full. Contact the organizer.',
  );
}

/**
 * Puts a booking in a group (or in none) and moves its place with it: the group it leaves
 * gives one back, the group it joins takes one. Both screens that link a booking to a group
 * use this, so the counts agree whichever one was used. Ids are checked for the organization.
 */
export async function moveBookingToGroup(
  prisma: PrismaClient, notifications: NotificationsService, tenantId: string, bookingId: string, groupId: string | null, actorUserId?: string,
) {
  await findOwned(prisma.booking, bookingId, tenantId, 'Booking', {}, { id: true });
  if (groupId) await findOwned(prisma.tripGroup, groupId, tenantId, 'Group', {}, { id: true });
  let moved = false;
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM plugin_booking.bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const booking = await tx.booking.findFirst({ where: { id: bookingId, tenantId } });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.groupId === groupId) return booking;
    // A closed booking may still be taken out of a group, never put in one.
    if (groupId) assertBookingOpen(booking.status);
    // Both groups in one order, so two bookings changing places cannot wait for each other.
    await lockRows(tx, 'group', [booking.groupId, groupId]);
    if (!RELEASED_BOOKING_STATUSES.includes(booking.status)) await releaseGroupPlace(tx, tenantId, booking.groupId);
    if (groupId) await takeGroupPlace(tx, groupId);
    moved = true;
    return tx.booking.update({ where: { id: bookingId }, data: { groupId, ...NEXT_VERSION } });
  });
  if (moved) await notifications.notifyTripChange(result, actorUserId, 'The travel group changed. Open your travel plan to see it.');
  return result;
}
