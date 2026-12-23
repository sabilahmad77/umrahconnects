import { describe, expect, it } from 'vitest';
import { receiptEmail } from './receipt-email';
import type { BookingReceipt } from './receipts.service';

const receipt: BookingReceipt = {
  bookingId: 'b', reference: 'ABCD1234', bookingStatus: 'CONFIRMED', bookedAt: '2026-12-01T00:00:00.000Z',
  listingName: 'Coach\nhttps://evil.example/pay', startDate: null, endDate: null, partySize: 2, customerName: 'Guest',
  seller: { name: 'Fast Coaches', organizationName: 'Haramain Transport' }, currency: 'SAR', totalCents: 18_000,
  paidCents: 13_000, refundedCents: 5_000, heldCents: 0,
  entries: [
    { kind: 'PAYMENT', at: '2026-12-01T10:00:00.000Z', amountCents: 18_000, currency: 'SAR' },
    { kind: 'REFUND', at: '2026-12-02T10:00:00.000Z', amountCents: 5_000, currency: 'SAR' },
  ],
};
const event = { reason: 'refund' as const, amountCents: 5_000, currency: 'SAR' };

describe('receipt email', () => {
  it('states the seller, the amounts and that it is not a tax invoice', () => {
    const mail = receiptEmail({ locale: 'en', timezone: 'Asia/Riyadh' }, receipt, event, 'https://web/x');
    expect(mail.subject).toBe('Refund receipt: SAR 50.00, ABCD1234');
    for (const part of ['Fast Coaches (Haramain Transport)', 'Payment, SAR 180.00', 'Refund, SAR 50.00', 'Paid after refunds: SAR 130.00', 'not a tax invoice']) expect(mail.text).toContain(part);
  });
  it('a line break in a listing name cannot put a link of its own in the email', () => {
    const mail = receiptEmail({}, receipt, event, 'https://web/x');
    expect(mail.text.split('\n').filter((l) => /^https?:/.test(l))).toEqual(['https://web/x', 'https://umrahconnect.io']);
  });
  it('is Arabic for a person who chose Arabic', () => {
    expect(receiptEmail({ locale: 'ar' }, receipt, event, 'https://web/x').subject).toContain('إيصال استرداد');
  });
});
