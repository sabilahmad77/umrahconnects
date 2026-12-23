import { isHeldForRefund, keptCents, refundableCents } from '@/components/finance/refund-dialog';
import { saudiDateTime } from './dates';

/**
 * The spreadsheets people keep their books with: every amount has its currency on the same row,
 * and moments are in Saudi time, so a sum per month agrees with the reports.
 */
const major = (cents: unknown) => (Number(cents ?? 0) / 100).toFixed(2);
/** Not a customer's payment: money recorded against a supplier's invoice or a credit note. */
const isOutgoing = (p: any) => ['VENDOR', 'CREDIT_NOTE'].includes(String(p.invoice?.type));

export const bookingRows = (bookings: any[]): unknown[][] => [
  ['Booking', 'Status', 'Currency', 'Total', 'Paid', 'Created (Saudi time)'],
  ...bookings.map((b) => [b.bookingRef, b.status, b.currency, major(b.totalAmountCents), major(b.paidAmountCents), saudiDateTime(b.createdAt)]),
];

export const paymentRows = (payments: any[], counterparty: (p: any) => string): unknown[][] => [
  [
    'Reference', 'Invoice', 'Counterparty', 'Method', 'Direction', 'Currency', 'Amount', 'Kept',
    'Refunded', 'Lost in dispute', 'Held for refund', 'Refund currency', 'Captured', 'Captured currency', 'Status', 'Paid at (Saudi time)',
  ],
  ...payments.map((p) => [
    p.gatewayRef ?? '', p.invoice?.invoiceRef ?? '', counterparty(p), p.gateway ?? '', isOutgoing(p) ? 'Paid out' : 'Received',
    p.currency ?? '', major(p.amountCents), major(keptCents(p)),
    // These move in the currency the provider took, which can differ from the one asked for.
    major(p.refundedCents), major(p.chargebackCents), major(isHeldForRefund(p) ? refundableCents(p) : 0), p.capturedCurrency ?? p.currency ?? '',
    p.capturedCents == null ? '' : major(p.capturedCents), p.capturedCents == null ? '' : (p.capturedCurrency ?? p.currency ?? ''),
    p.status, saudiDateTime(p.paidAt),
  ]),
];

export const hotelBookingRows = (bookings: any[]): unknown[][] => [
  ['Guest', 'Email', 'Phone', 'Hotel', 'Room', 'Check-in', 'Check-out', 'Guests', 'Source', 'Status', 'Currency', 'Amount'],
  ...bookings.map((b) => [
    b.guestName, b.guestEmail ?? '', b.guestPhone ?? '', b.hotel?.name ?? '', b.room?.roomNumber ?? '',
    b.checkIn?.slice(0, 10) ?? '', b.checkOut?.slice(0, 10) ?? '', b.guests, b.source, b.status, b.currency ?? 'SAR', major(b.totalAmountCents),
  ]),
];

export const tripRows = (trips: any[]): unknown[][] => [
  ['Customer', 'Type', 'Phone', 'Route', 'Vehicle', 'Driver', 'Pickup (Saudi time)', 'Passengers', 'Currency', 'Price', 'Status'],
  ...trips.map((a) => [
    a.customerName ?? '', a.customerType ?? '', a.customerPhone ?? '', a.route?.name ?? '', a.vehicle?.plateNumber ?? '',
    a.driver ? `${a.driver.firstName} ${a.driver.lastName}` : '', saudiDateTime(a.scheduledAt), a.passengerCount,
    a.currency ?? 'SAR', major(a.priceCents), a.status,
  ]),
];
