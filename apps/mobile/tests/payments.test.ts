import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingHasBalance, budgetText, bookingPayUrl, canPayInvoice, canPayListingBooking, customerMayCancel, draftInvoiceBody, formatMoney, listingBookingPaymentLabel, lineTotalCents, mayRateSeller, invoiceBalanceCents, outstandingCents,
  providerBookingMoves, sellerLabel, sellerScore, toCents, webPages, invoiceStatus, otherCurrencyLines, travelerInvoiceStatus,
} from '../lib/pure/payments.ts';

test('a marketplace booking is payable until it is paid or closed (createCheckout refusals)', () => {
  assert.equal(canPayListingBooking({ status: 'PENDING', paymentStatus: 'UNPAID' }), true);
  assert.equal(canPayListingBooking({ status: 'CONFIRMED', paymentStatus: 'PARTIAL' }), true);
  assert.equal(canPayListingBooking({ status: 'CONFIRMED', paymentStatus: 'PAID' }), false);
  for (const status of ['CANCELLED', 'REFUNDED', 'COMPLETED']) assert.equal(canPayListingBooking({ status, paymentStatus: 'UNPAID' }), false, status);
});

test('held money blocks paying and cancelling; refunded money is not asked for again', () => {
  const held = { status: 'PENDING', paymentStatus: 'UNPAID', totalAmountCents: 100, paidCents: 0, heldCents: 90 };
  assert.deepEqual([canPayListingBooking(held), customerMayCancel(held), listingBookingPaymentLabel(held)], [false, false, 'REFUND PENDING']);
  const refunded = { status: 'CONFIRMED', paymentStatus: 'PARTIAL', totalAmountCents: 100, paidCents: 70, refundedCents: 30 };
  assert.deepEqual([canPayListingBooking(refunded), listingBookingPaymentLabel(refunded)], [false, 'PARTLY REFUNDED']);
  const lost = { ...refunded, refundedCents: 0 };
  assert.deepEqual([canPayListingBooking(lost), listingBookingPaymentLabel(lost)], [true, 'PARTIAL']);
});

test('a customer may cancel only a pending, unpaid booking', () => {
  assert.equal(customerMayCancel({ status: 'PENDING', paymentStatus: 'UNPAID' }), true);
  assert.equal(customerMayCancel({ status: 'PENDING', paymentStatus: 'PARTIAL' }), false);
  assert.equal(customerMayCancel({ status: 'CONFIRMED', paymentStatus: 'UNPAID' }), false);
});

test('an invoice takes money only when issued with a balance', () => {
  for (const status of ['ISSUED', 'SENT', 'PARTIALLY_PAID', 'OVERDUE']) {
    assert.equal(canPayInvoice({ status, totalCents: 100, paidCents: 0 }), true, status);
  }
  for (const status of ['DRAFT', 'PAID', 'VOID', 'CANCELLED']) {
    assert.equal(canPayInvoice({ status, totalCents: 100, paidCents: 0 }), false, status);
  }
  assert.equal(canPayInvoice({ status: 'ISSUED', totalCents: 100, paidCents: 100 }), false);
  assert.equal(canPayInvoice({ status: 'ISSUED' }), false);
});

test('an unknown balance is not a zero balance, and never negative', () => {
  assert.equal(outstandingCents(100, 40), 60);
  assert.equal(outstandingCents('100', '40'), 60);
  assert.equal(outstandingCents(100, 150), 0);
  assert.equal(outstandingCents(undefined, 0), null);
  assert.equal(outstandingCents(100, null), null);
  assert.equal(outstandingCents('abc', 0), null);
});

test('an organization booking has a balance unless settled, cancelled or refunded', () => {
  assert.equal(bookingHasBalance({ id: 'b', status: 'CONFIRMED', totalAmountCents: 100, paidAmountCents: 40 }), true);
  assert.equal(bookingHasBalance({ id: 'b', status: 'FULLY_PAID', totalAmountCents: 100, paidAmountCents: 100 }), false);
  assert.equal(bookingHasBalance({ id: 'b', status: 'CANCELLED', totalAmountCents: 100, paidAmountCents: 0 }), false);
  assert.equal(bookingHasBalance({ id: 'b', status: 'CONFIRMED' }), false);
});

test('hand-off pages exist on the web app', () => {
  const web = 'https://umrahconnect.io';
  assert.equal(webPages.myBookings(web), 'https://umrahconnect.io/my-bookings');
  assert.equal(webPages.invoice(web, 'i 1'), 'https://umrahconnect.io/finance/invoices/i%201');
  const booking = { id: 'b1', status: 'CONFIRMED' };
  assert.equal(bookingPayUrl(web, booking, []), 'https://umrahconnect.io/bookings/b1');
  assert.equal(bookingPayUrl(web, booking, [{ id: 'd', status: 'DRAFT', totalCents: 100, paidCents: 0 }]), 'https://umrahconnect.io/bookings/b1');
  assert.equal(bookingPayUrl(web, booking, [{ id: 'd', status: 'DRAFT', totalCents: 100, paidCents: 0 }, { id: 'i', status: 'ISSUED', totalCents: 100, paidCents: 0 }]), 'https://umrahconnect.io/finance/invoices/i');
});

test('money uses the server currency and never invents a figure', () => {
  assert.equal(formatMoney(4250000, 'SAR'), 'SAR 42,500');
  assert.equal(formatMoney(1050, 'USD'), 'USD 10.50');
  assert.equal(formatMoney('1050', null), 'SAR 10.50');
  assert.equal(formatMoney(null, 'SAR'), '—');
  assert.equal(formatMoney(undefined, 'SAR'), '—');
  assert.equal(formatMoney('x', 'SAR'), '—');
});

test('amounts typed in major units', () => {
  assert.equal(toCents('10'), 1000);
  assert.equal(toCents('10.5'), 1050);
  assert.equal(toCents(' 19.99 '), 1999);
  for (const bad of ['', '0', '0.00', '-1', '1.234', 'abc', '1,000']) assert.equal(toCents(bad), null, bad);
});

test('a provider moves its own bookings; payment states are never offered', () => {
  assert.deepEqual(providerBookingMoves('PENDING'), ['CONFIRMED', 'CANCELLED']);
  assert.deepEqual(providerBookingMoves('CONFIRMED'), ['COMPLETED', 'CANCELLED']);
  assert.deepEqual(providerBookingMoves('PAID'), ['COMPLETED']);
  for (const closed of ['COMPLETED', 'CANCELLED', 'REFUNDED', undefined]) assert.deepEqual(providerBookingMoves(closed), [], String(closed));
});

test('a draft invoice carries its amount as the subtotal, not only on the line', () => {
  const body = draftInvoiceBody(' Client ', '', 12345);
  assert.equal(body.subtotalCents, 12345);
  assert.deepEqual(body.lineItems, [{ description: 'Service', quantity: 1, unitPriceCents: 12345 }]);
  assert.equal(body.clientName, 'Client');
});

test('an invoice line shows its amount in every shape the API stores', () => {
  assert.equal(lineTotalCents({ quantity: 2, unitPriceCents: 150 }), 300);
  assert.equal(lineTotalCents({ qty: 3, unitPrice: 1.5 }), 450);
  assert.equal(lineTotalCents({ qty: 2, unitPriceCents: 150, totalCents: 345 }), 345);
  assert.equal(lineTotalCents({ total: 12.34 }), 1234);
  assert.equal(lineTotalCents({ description: 'No price' }), null);
});

test('a seller can be rated only for a completed booking', () => {
  const listing = { vendorId: 'v1' };
  assert.equal(mayRateSeller({ status: 'COMPLETED', listing }), true);
  for (const status of ['PENDING', 'CONFIRMED', 'PAID', 'CANCELLED', 'REFUNDED']) assert.equal(mayRateSeller({ status, listing }), false, status);
});

test('a seller is shown with its approved organization, and with a score only once rated', () => {
  assert.equal(sellerLabel({ name: 'Zamzam Suites', organizationName: 'Al Noor Hotels' }), 'Zamzam Suites (Al Noor Hotels)');
  assert.equal(sellerLabel({ name: 'Al Noor Hotels', organizationName: 'al noor hotels ' }), 'Al Noor Hotels');
  assert.equal(sellerLabel({ name: 'Zamzam Suites', organizationName: null }), 'Zamzam Suites');
  assert.equal(sellerScore({ rating: '4.33', ratingCount: 3 }), 4.33);
  assert.equal(sellerScore({ rating: '0', ratingCount: 0 }), null);
  assert.equal(sellerScore({ rating: null, ratingCount: 0 }), null);
});

test('a budget with one open end says so', () => {
  assert.equal(budgetText(null, 200000, 'SAR'), 'Up to SAR 2,000');
  assert.equal(budgetText(100000, null, 'SAR'), 'From SAR 1,000');
  assert.equal(budgetText(100000, 200000, 'SAR'), 'SAR 1,000 – SAR 2,000');
  assert.equal(budgetText(null, undefined), '—');
});

test('amounts keep their own currency and their halalas, and other currencies are listed apart', () => {
  assert.equal(formatMoney(135050, 'SAR'), 'SAR 1,350.50');
  assert.deepEqual(otherCurrencyLines([
    { currency: 'USD', collectedCents: 83000, outstandingCents: 18000, draftCents: 0 },
    { currency: 'EUR', collectedCents: 0, outstandingCents: 0, draftCents: 3333 },
  ]), ['USD 830 collected, USD 180 outstanding', 'EUR 33.33 in drafts']);
  assert.deepEqual(otherCurrencyLines(undefined), []);
});

test('an invoice past its day is shown as overdue even when nobody marked it', () => {
  assert.equal(invoiceStatus({ status: 'SENT', isOverdue: true }), 'OVERDUE');
  assert.equal(invoiceStatus({ status: 'SENT', isOverdue: false }), 'SENT');
  assert.equal(invoiceStatus({ status: 'OVERDUE' }), 'OVERDUE');
});

test('a void or cancelled invoice owes nothing', () => {
  assert.equal(invoiceBalanceCents({ status: 'VOID', totalCents: 15050, paidCents: 0 }), 0);
  assert.equal(invoiceBalanceCents({ status: 'CANCELLED', totalCents: 15050, paidCents: 0 }), 0);
  assert.equal(invoiceBalanceCents({ status: 'SENT', totalCents: 15050, paidCents: 50 }), 15000);
});

test('a traveler reads what an invoice asks of them, not the internal status', () => {
  const label = (status: string, isOverdue = false) => travelerInvoiceStatus({ status, isOverdue }).label;
  assert.deepEqual(['ISSUED', 'SENT', 'PARTIALLY_PAID', 'PAID'].map((st) => label(st)), ['To pay', 'To pay', 'Partly paid', 'Paid']);
  assert.equal(label('PARTIALLY_PAID', true), 'Overdue');
});
