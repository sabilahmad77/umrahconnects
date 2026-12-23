import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/** A cancelled booking (or one refunded after it was cancelled) no longer holds a group place. */
const RELEASED_STATUSES = ['CANCELLED', 'REFUNDED'];

/** Give back the group place a booking held; the counter never goes below zero. */
export async function releaseGroupPlace(tx: Tx, tenantId: string, groupId: string | null): Promise<void> {
  if (!groupId) return;
  await tx.tripGroup.updateMany({
    where: { id: groupId, tenantId, enrolledCount: { gt: 0 } },
    data: { enrolledCount: { decrement: 1 } },
  });
}

/**
 * Put a booking in a group, move it to another one, or take it out (null), and keep both
 * groups' counters in step. The booking row is locked, so a repeated click or a cancellation
 * at the same moment moves the counters once. The caller has checked who owns both.
 */
export async function moveBookingToGroup(tx: Tx, tenantId: string, bookingId: string, groupId: string | null) {
  await tx.$queryRaw`SELECT 1 FROM "plugin_booking"."bookings" WHERE id = ${bookingId}::uuid FOR UPDATE`;
  const current = await tx.booking.findFirstOrThrow({
    where: { id: bookingId, tenantId },
    select: { groupId: true, status: true },
  });
  if (current.groupId !== groupId && !RELEASED_STATUSES.includes(current.status)) {
    await releaseGroupPlace(tx, tenantId, current.groupId);
    if (groupId) {
      await tx.tripGroup.update({ where: { id: groupId }, data: { enrolledCount: { increment: 1 } } });
    }
  }
  return tx.booking.update({ where: { id: bookingId }, data: { groupId } });
}
