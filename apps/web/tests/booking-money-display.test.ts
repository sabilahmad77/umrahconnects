import { describe, expect, it } from 'vitest';
import { bookingDueCents, canPayBooking, customerMayCancel, paymentLabel } from '../components/my-bookings/my-bookings-view';
import { entryAmount, hasReceipt } from '../components/my-bookings/receipt';
import { invoiceOutstandingCents } from '../components/finance/invoice-detail';

const booking = { status: 'CONFIRMED', paymentStatus: 'PARTIAL', totalAmountCents: 18_000, paidCents: 13_000, refundedCents: 0, heldCents: 0 };

describe('what a traveler is told about a booking payment', () => {
  it('money the provider refunded is not asked for again', () => {
    const b = { ...booking, refundedCents: 5_000 };
    expect([bookingDueCents(b), canPayBooking(b), paymentLabel(b)]).toEqual([0, false, 'Partly refunded']);
  });
  it('money lost in a dispute is still owed', () => {
    expect([bookingDueCents(booking), canPayBooking(booking), paymentLabel(booking)]).toEqual([5_000, true, 'Part paid']);
  });
  it('a held payment blocks paying again and cancelling', () => {
    const b = { ...booking, status: 'PENDING', paymentStatus: 'UNPAID', paidCents: 0, heldCents: 20_000 };
    expect([canPayBooking(b), customerMayCancel(b), paymentLabel(b)]).toEqual([false, false, 'Refund pending']);
  });
  it('an unpaid booking still takes money from a server that sends no amounts', () => {
    expect(canPayBooking({ status: 'PENDING', paymentStatus: 'UNPAID' })).toBe(true);
  });
});

it('a void or cancelled invoice has nothing outstanding', () => {
  expect(['ISSUED', 'VOID', 'CANCELLED'].map((status) => invoiceOutstandingCents({ status, totalCents: 300, paidCents: 100 }))).toEqual([200, 0, 0]);
});

describe('receipts', () => {
  it('one is offered once any money was taken, also when all of it went back', () => {
    expect(hasReceipt({})).toBe(false);
    for (const key of ['paidCents', 'refundedCents', 'lostCents', 'heldCents', 'heldRefundedCents']) expect(hasReceipt({ [key]: 100 })).toBe(true);
  });
  it('money that went back carries a minus sign; a refund that failed does not', () => {
    const amount = (kind: any) => entryAmount({ kind, amountCents: 5_000, currency: 'SAR' });
    expect(['PAYMENT', 'REFUND', 'REFUND_FAILED', 'DISPUTE_LOST'].map(amount)).toEqual(['SAR 50.00', '−SAR 50.00', 'SAR 50.00', '−SAR 50.00']);
  });
});
