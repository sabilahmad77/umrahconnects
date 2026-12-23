import { Payment, PaymentStatus } from '@prisma/client';
import { netCents } from '../bookings/booking-money';

/** How a captured payment counts: shared by the ledger, the booking lists and the receipts. */

/**
 * `gatewayStatus` of a capture that reached us after the record it paid for was
 * closed (a cancelled booking, a void invoice). Such money is held as DISPUTED —
 * never counted towards the record, never reviving it — until it is refunded;
 * the payment then becomes REFUNDED and keeps this marker as its history.
 */
export const CAPTURED_AFTER_CANCEL = 'CAPTURED_AFTER_CANCEL';
/** `gatewayStatus` of a capture whose amount or currency differs from the record; held the same way. */
export const AMOUNT_MISMATCH = 'AMOUNT_MISMATCH';
/** Holds whose money was never counted towards what the payment was for. */
export const UNCOUNTED_HOLDS = [CAPTURED_AFTER_CANCEL, AMOUNT_MISMATCH];
/**
 * Captured money that is held, uncounted, until it is refunded in full: what it paid for was
 * closed first, or the provider captured something else than the payment's record says.
 */
export function isHeldForRefund(p: Pick<Payment, 'status' | 'gatewayStatus' | 'paidAt'>): boolean {
  if (p.status !== PaymentStatus.DISPUTED) return false;
  return p.gatewayStatus === AMOUNT_MISMATCH || (p.gatewayStatus === CAPTURED_AFTER_CANCEL && !!p.paidAt);
}

/** What the provider took: the record's amount, unless the payment is held for a different one. */
export const capturedCents = (p: Pick<Payment, 'amountCents' | 'capturedCents'>) =>
  BigInt(p.capturedCents ?? p.amountCents);

/**
 * Whether this captured payment is part of the paid total of what it pays for. An open dispute
 * still counts; a lost one was taken off when it closed; an uncounted hold never went on, and
 * keeps its marker after it is refunded.
 */
export function countsTowardsTarget(p: Pick<Payment, 'status' | 'gatewayStatus' | 'paidAt'>): boolean {
  if (UNCOUNTED_HOLDS.includes(p.gatewayStatus ?? '')) return false;
  return p.status !== PaymentStatus.DISPUTED || (p.gatewayStatus === 'DISPUTE_OPEN' && !!p.paidAt);
}

/** One marketplace booking's money, in cents of the booking's currency unless said otherwise. */
export interface ListingBookingMoney {
  /** Received, net of refunds and lost disputes. */
  paidCents: number;
  /** Given back out of money that had counted. */
  refundedCents: number;
  /** Returned to the payer by their bank after a lost dispute. */
  lostCents: number;
  /** Taken but never counted, and not refunded yet; in `heldCurrency`. */
  heldCents: number;
  heldCurrency?: string;
  /** Such money after its refund. */
  heldRefundedCents: number;
}

/** The money of one marketplace booking from its captured payments. */
export function bookingMoney(payments: Payment[]): ListingBookingMoney {
  const money: ListingBookingMoney = { paidCents: 0, refundedCents: 0, lostCents: 0, heldCents: 0, heldRefundedCents: 0 };
  for (const p of payments) {
    if (UNCOUNTED_HOLDS.includes(p.gatewayStatus ?? '')) {
      money.heldRefundedCents += Number(p.refundedCents);
      if (isHeldForRefund(p)) {
        money.heldCents += Number(capturedCents(p) - BigInt(p.refundedCents));
        money.heldCurrency = p.capturedCurrency ?? p.currency;
      }
      continue;
    }
    if (countsTowardsTarget(p)) money.paidCents += Number(netCents(p));
    money.refundedCents += Number(p.refundedCents);
    money.lostCents += Number(p.chargebackCents);
  }
  return money;
}
