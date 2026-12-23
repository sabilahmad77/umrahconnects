import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ apiClient: { get } }));

import { keptCents } from '@/components/finance/refund-dialog';
import { bookingRows, hotelBookingRows, paymentRows, roomingRows, tripRows } from '@/lib/export-rows';
import { fetchAll } from '@/lib/fetch-all';
import { saudiToday, saudiDateTime } from '@/lib/dates';

/** Rows by their column names, so a test does not depend on column order. */
const named = ([head, ...rows]: unknown[][]) => rows.map((r) => Object.fromEntries(r.map((v, i) => [head[i], v])));

describe('what a payment still brings in', () => {
  const p = { amountCents: 100000, refundedCents: 0, chargebackCents: 0, currency: 'SAR', paidAt: '2026-12-01T00:00:00Z' };
  it.each([
    ['captured', { ...p, status: 'COMPLETED' }, 100000],
    ['part refunded', { ...p, status: 'PARTIALLY_REFUNDED', refundedCents: 25050 }, 74950],
    ['part lost in a dispute', { ...p, status: 'COMPLETED', chargebackCents: 40000 }, 60000],
    ['captured, dispute open', { ...p, status: 'DISPUTED', gatewayStatus: 'DISPUTE_OPEN' }, 100000],
    ['held: wrong amount', { ...p, status: 'DISPUTED', gatewayStatus: 'AMOUNT_MISMATCH' }, 0],
    ['refunded', { ...p, status: 'REFUNDED', refundedCents: 100000 }, 0],
    ['never paid', { ...p, status: 'PENDING', paidAt: null }, 0],
    ['paid to a supplier', { ...p, status: 'COMPLETED', invoice: { type: 'VENDOR' } }, 0],
  ])('%s', (_, payment, kept) => expect(keptCents(payment)).toBe(kept));
});

describe('spreadsheets', () => {
  it('put the currency beside every amount, and moments in Saudi time', () => {
    const [booking] = named(bookingRows([{ bookingRef: 'B1', status: 'CONFIRMED', currency: 'USD', totalAmountCents: 101000, paidAmountCents: 83000, createdAt: '2026-12-31T22:00:00Z' }]));
    expect(booking).toMatchObject({ Currency: 'USD', Total: '1010.00', Paid: '830.00', 'Created (Saudi time)': '2027-01-01 01:00' });
    expect(named(hotelBookingRows([{ currency: 'EUR', totalAmountCents: 3333 }]))[0]).toMatchObject({ Currency: 'EUR', Amount: '33.33' });
    expect(named(tripRows([{ currency: 'USD', priceCents: 12050, scheduledAt: '2026-12-31T21:30:00Z' }]))[0]).toMatchObject({
      Currency: 'USD', Price: '120.50', 'Pickup (Saudi time)': '2027-01-01 00:30',
    });
  });

  it('a trip names the driver to call and where to pick up', () => {
    const route = { name: 'Airport', pickupPoint: 'Terminal 1', dropoffPoint: 'Clock Tower' };
    const driver = { firstName: 'Omar', lastName: 'Saleh', phone: '+966500000000' };
    const [own, usual] = named(tripRows([{ route, driver, pickupLocation: 'Gate 4' }, { route }]));
    expect(own).toMatchObject({ Driver: 'Omar Saleh', 'Driver phone': '+966500000000', 'Pickup point': 'Gate 4', 'Drop-off point': 'Clock Tower' });
    expect(usual).toMatchObject({ Driver: '', 'Driver phone': '', 'Pickup point': 'Terminal 1' });
  });

  it('a rooming list has a row for each traveler and no passport number', () => {
    const people = new Map([['p1', { firstNameEn: 'Aisha', lastNameEn: 'Khan', firstNameAr: 'عائشة', passportNumber: 'X123' }]]);
    const stay = { booking: { bookingRef: 'B1' }, roomNumber: '204', checkIn: '2027-01-10T00:00:00Z', checkOut: '2027-01-14T00:00:00Z' };
    const rows = roomingRows('Hotel A', [{ ...stay, pilgrims: ['p1', 'gone'] }, { ...stay, roomNumber: null, pilgrims: [] }], people);
    expect(named(rows)).toEqual([
      { Hotel: 'Hotel A', Booking: 'B1', Room: '204', 'Check-in': '2027-01-10', 'Check-out': '2027-01-14', Traveler: 'Aisha Khan', 'Name in Arabic': 'عائشة' },
      expect.objectContaining({ Room: '204', Traveler: 'Archived traveler' }),
      expect.objectContaining({ Room: '', Traveler: '' }),
    ]);
    expect(JSON.stringify(rows)).not.toContain('X123');
  });

  it('keep a supplier payment and a capture in another currency recognisable', () => {
    const rows = named(paymentRows([
      { amountCents: 50000, currency: 'SAR', status: 'COMPLETED', paidAt: '2026-12-01T00:00:00Z', invoice: { type: 'VENDOR' } },
      { amountCents: 50000, currency: 'SAR', status: 'DISPUTED', gatewayStatus: 'AMOUNT_MISMATCH', capturedCents: 50000, capturedCurrency: 'USD' },
    ], () => 'x'));
    expect(rows[0]).toMatchObject({ Direction: 'Paid out', Kept: '0.00' });
    expect(rows[1]).toMatchObject({ Direction: 'Received', Kept: '0.00', Captured: '500.00', 'Captured currency': 'USD' });
  });
});

describe('money that is refunded or held', () => {
  const asked = { amountCents: 10000, currency: 'SAR' };
  const held = { ...asked, status: 'DISPUTED', gatewayStatus: 'AMOUNT_MISMATCH' };
  it.each([
    ['refunded in the currency that was taken', { ...asked, status: 'REFUNDED', capturedCents: 9000, capturedCurrency: 'USD', refundedCents: 9000 }, ['0.00', '90.00', '0.00', 'USD']],
    ['held in another currency', { ...held, capturedCents: 9000, capturedCurrency: 'USD' }, ['0.00', '0.00', '90.00', 'USD']],
    ['held, part returned', { ...held, capturedCents: 7000, capturedCurrency: 'SAR', refundedCents: 2000 }, ['0.00', '20.00', '50.00', 'SAR']],
    ['held after a cancellation', { ...asked, status: 'DISPUTED', gatewayStatus: 'CAPTURED_AFTER_CANCEL' }, ['0.00', '0.00', '100.00', 'SAR']],
    ['dispute open: counted, not held', { ...asked, status: 'DISPUTED', gatewayStatus: 'DISPUTE_OPEN', paidAt: '2026-12-01T00:00:00Z' }, ['100.00', '0.00', '0.00', 'SAR']],
  ])('%s', (_, payment, expected) => {
    const [row] = named(paymentRows([payment], () => 'x'));
    expect(['Kept', 'Refunded', 'Held for refund', 'Refund currency'].map((k) => row[k])).toEqual(expected);
  });
});

describe('an export', () => {
  beforeEach(() => get.mockReset());
  it('has every page of the list', async () => {
    const all = Array.from({ length: 230 }, (_, i) => ({ id: i }));
    get.mockImplementation(async (_: string, options: any) => {
      const { page, limit } = options?.params ?? {};
      return { data: { data: { total: 230, items: all.slice((page - 1) * limit, page * limit) } } };
    });
    expect(await fetchAll('/bookings', { status: 'CONFIRMED' })).toEqual(all);
    expect(get).toHaveBeenCalledTimes(3);
    expect(get.mock.calls[2][1].params).toEqual({ status: 'CONFIRMED', page: 3, limit: 100 });
  });
  it('stops when a page comes back empty', async () => {
    get.mockResolvedValue({ data: { data: { total: 5, items: [] } } });
    expect(await fetchAll('/bookings')).toEqual([]);
  });
});

describe('Saudi time', () => {
  it('starts its day three hours before UTC', () => {
    expect(saudiToday(new Date('2026-12-31T20:59:59Z'))).toBe('2026-12-31');
    expect(saudiToday(new Date('2026-12-31T21:00:00Z'))).toBe('2027-01-01');
    expect(saudiDateTime(null)).toBe('');
  });
});
