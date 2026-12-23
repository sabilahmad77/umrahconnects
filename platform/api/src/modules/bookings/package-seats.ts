import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { lockRows } from '../../common/row-lock';

type Tx = Prisma.TransactionClient;
type Db = Pick<Tx, '$queryRaw'>;

/**
 * Seats taken in packages: every booking that was not cancelled or refunded, a draft included,
 * takes one seat per person. The people are the travelers listed on it or the number it was
 * made for, whichever is more. Always counted from the bookings, so it cannot drift.
 */
export async function seatsTaken(db: Db, tenantId: string, packageIds: string[]): Promise<Map<string, number>> {
  if (!packageIds.length) return new Map();
  const rows = await db.$queryRaw<{ package_id: string; seats: bigint }[]>`
    SELECT b.package_id, SUM(GREATEST(1, COALESCE(b.traveler_count, 1), COALESCE(p.listed, 0))) AS seats
    FROM plugin_booking.bookings b
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS listed FROM plugin_booking.booking_pilgrims bp WHERE bp.booking_id = b.id
    ) p ON TRUE
    WHERE b.tenant_id = ${tenantId}::uuid AND b.package_id = ANY(${packageIds}::uuid[])
      AND b.status::text NOT IN ('CANCELLED', 'REFUNDED')
    GROUP BY b.package_id`;
  return new Map(rows.map((r) => [r.package_id, Number(r.seats)]));
}

/** Locks the package until the transaction ends and refuses more people than it has seats left for. */
export async function claimPackageSeats(tx: Tx, tenantId: string, packageId: string, seats: number) {
  await lockRows(tx, 'package', [packageId]);
  const pkg = await tx.package.findFirst({
    where: { id: packageId, tenantId, deletedAt: null }, select: { name: true, maxCapacity: true },
  });
  if (!pkg) throw new NotFoundException('Package not found');
  const left = pkg.maxCapacity - ((await seatsTaken(tx, tenantId, [packageId])).get(packageId) ?? 0);
  if (seats <= left) return;
  throw new ConflictException(
    left > 0
      ? `Only ${left} seat${left === 1 ? '' : 's'} left in ${pkg.name}, and ${seats} are needed. Raise the package capacity to take more people.`
      : `There are no seats left in ${pkg.name}. Raise the package capacity to take more people.`,
  );
}

/** The seats one booking takes. */
export const bookingSeats = (travelerCount: number | null, listed: number) => Math.max(1, travelerCount ?? 1, listed);
