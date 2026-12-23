import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { HOTEL_BOOKING_TERMINAL_STATUSES } from '../hotels/hotel-workflow';
import { OPEN_ASSIGNMENT_STATUSES } from '../transport/transport-workflow';

/**
 * What happens to an organization when its only member deletes their account. Customers must
 * not be left with a booking or a payment that nobody runs any more, so the deletion is
 * refused while something is open; otherwise nothing of the organization stays on sale.
 *
 * Every status counted here is one the member can end themselves (complete, cancel, void,
 * refund), so the refusal never makes the account impossible to delete.
 */
type Tx = Prisma.TransactionClient;

/** Set by the marketplace on a request whose accepted offer became a booking. */
export const CONVERTED = '_conversion';

const OPEN_WORK = {
  /** A draft is not agreed with the customer; one that took money is PARTIALLY_PAID. */
  bookings: (tx: Tx, tenantId: string) =>
    tx.booking.count({ where: { tenantId, status: { notIn: ['DRAFT', 'COMPLETED', 'CANCELLED', 'REFUNDED'] } } }),
  'marketplace bookings': (tx: Tx, tenantId: string) =>
    tx.listingBooking.count({
      where: { listing: { vendor: { tenantId } }, status: { notIn: ['COMPLETED', 'CANCELLED', 'REFUNDED'] } },
    }),
  'hotel bookings': (tx: Tx, tenantId: string) =>
    tx.hotelBooking.count({ where: { tenantId, status: { notIn: [...HOTEL_BOOKING_TERMINAL_STATUSES] } } }),
  'transport trips': (tx: Tx, tenantId: string) =>
    tx.transportAssignment.count({ where: { tenantId, status: { in: [...OPEN_ASSIGNMENT_STATUSES] } } }),
  'unpaid customer invoices': (tx: Tx, tenantId: string) =>
    tx.invoice.count({
      where: { tenantId, type: 'CUSTOMER', status: { in: ['ISSUED', 'SENT', 'PARTIALLY_PAID', 'OVERDUE'] } },
    }),
  /**
   * Money in motion, disputed, or held until it is refunded. A checkout that was only opened
   * (PENDING) belongs to one of the records above and is closed with it. A dispute that was
   * lost or won is over. A refund attempt still PENDING was sent without a known outcome;
   * refunding the payment again settles it with the provider first.
   */
  'payments in progress, on hold or in dispute': (tx: Tx, tenantId: string) =>
    tx.payment.count({
      where: {
        tenantId,
        OR: [
          { status: { in: ['PROCESSING', 'AUTHORIZED'] } },
          { status: 'DISPUTED', gatewayStatus: { in: ['DISPUTE_OPEN', 'CAPTURED_AFTER_CANCEL', 'AMOUNT_MISMATCH'] } },
          { transactions: { some: { type: 'REFUND_ATTEMPT', status: 'PENDING' } } },
        ],
      },
    }),
};

/** Refuses (409 ORG_HAS_OPEN_WORK) while the organization owes a customer something, naming what. */
export async function assertNothingOpen(tx: Tx, tenantId: string): Promise<void> {
  const open: string[] = [];
  for (const [name, count] of Object.entries(OPEN_WORK)) {
    const n = await count(tx, tenantId);
    if (n > 0) open.push(`${name} (${n})`);
  }
  if (!open.length) return;
  throw new ConflictException({
    code: 'ORG_HAS_OPEN_WORK',
    message:
      `You are the only member of your organization, and it still has open work: ${open.join(', ')}. ` +
      'Complete, cancel or refund it, then delete your account. Nothing was deleted.',
  });
}

/** Archives every listing and withdraws the offers that could still become a booking. */
export async function takeOffSale(tx: Tx, tenantId: string, now: Date): Promise<{ listings: number; offers: number }> {
  const { count: listings } = await tx.listing.updateMany({
    where: { vendor: { tenantId }, OR: [{ status: { not: 'ARCHIVED' } }, { isActive: true }] },
    data: { status: 'ARCHIVED', isActive: false },
  });

  // Offers belong to a person; former members' offers are the organization's too.
  const members = await tx.user.findMany({ where: { tenantId }, select: { id: true } });
  return { listings, offers: await withdrawOffers(tx, members.map((m) => m.id), now) };
}

/**
 * Withdraws the offers of these people that could still become a booking. A request whose
 * accepted offer was not converted yet is open again, so the traveler can choose another.
 */
export async function withdrawOffers(tx: Tx, providerIds: string[], now: Date): Promise<number> {
  const live: Prisma.RequestOfferWhereInput = {
    providerId: { in: providerIds },
    status: { in: ['PENDING', 'ACCEPTED'] },
  };
  // Accepting and converting an offer lock its request: read the offers once those have finished.
  const requestIds = (await tx.requestOffer.findMany({ where: live, select: { requestId: true } })).map((o) => o.requestId);
  if (requestIds.length) {
    await tx.$queryRaw`
      SELECT id FROM marketplace.marketplace_requests
       WHERE id IN (${Prisma.join(requestIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
  }
  const offers = await tx.requestOffer.findMany({
    where: live,
    select: { id: true, status: true, request: { select: { id: true, requirements: true } } },
  });
  const withdraw = offers.filter((o) => {
    const requirements = o.request.requirements as Record<string, unknown> | null;
    return o.status === 'PENDING' || !requirements?.[CONVERTED];
  });
  if (withdraw.length) {
    await tx.requestOffer.updateMany({
      where: { id: { in: withdraw.map((o) => o.id) } },
      data: { status: 'WITHDRAWN', respondedAt: now },
    });
    await tx.marketplaceRequest.updateMany({
      where: { acceptedOfferId: { in: withdraw.map((o) => o.id) }, status: 'FULFILLED' },
      data: { status: 'OPEN', acceptedOfferId: null },
    });
  }
  return withdraw.length;
}
