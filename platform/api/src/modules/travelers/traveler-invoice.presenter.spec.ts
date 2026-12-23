import { describe, expect, it } from 'vitest';
import { isShownInvoice, soleTraveler } from './invoice-access';
import { presentInvoice, presentLines } from './traveler-invoice.presenter';

const row: any = {
  id: 'i1', invoiceRef: 'INV-1', status: 'PARTIALLY_PAID', currency: 'SAR', issuedToName: 'Amina Rahman',
  issuedAt: new Date('2026-10-01'), dueAt: new Date('2999-01-01'), paidAt: null,
  subtotalCents: 100000n, taxCents: 15000n, discountCents: 5000n, totalCents: 110000n, paidCents: 40000n,
  // Columns that must never leave
  notes: 'internal', issuedToAddress: { email: 'payer@people.test' }, createdBy: 'staff-1', tenantId: 't1', pilgrimId: 'p1',
  bookingId: 'b1', vendorId: 'v1', rowVersion: 3, payments: [{ gatewayRef: 'pi_1' }], type: 'CUSTOMER',
  lineItems: [{ description: 'Package', qty: 1, unitPriceCents: 100000, costCents: 70000, internalNote: 'margin' }],
};
const issuer: any = { name: 'Org A', nameAr: null, licenseNumber: 'L1', email: 'a@org.test', phone: null, website: null, bankDetails: 'x', id: 't1' };

describe('traveler invoice presenter', () => {
  it('publishes exactly the listed fields, with what is still due', () => {
    expect(presentInvoice(row, issuer, 'Amina Rahman', 'BK-1')).toEqual({
      id: 'i1', invoiceRef: 'INV-1', status: 'PARTIALLY_PAID', isOverdue: false, currency: 'SAR',
      issuedAt: row.issuedAt, dueAt: row.dueAt, paidAt: null, issuedToName: 'Amina Rahman',
      subtotalCents: 100000, taxCents: 15000, discountCents: 5000, totalCents: 110000, paidCents: 40000, dueCents: 70000,
      lineItems: [{ description: 'Package', quantity: 1, unitPriceCents: 100000, totalCents: 100000 }],
      bookingRef: 'BK-1', traveler: { name: 'Amina Rahman' }, organization: { name: 'Org A' },
      issuer: { name: 'Org A', nameAr: null, licenseNumber: 'L1', email: 'a@org.test', phone: null, website: null },
    });
  });

  it('never shows a negative amount due', () => {
    expect(presentInvoice({ ...row, paidCents: 120000n }, issuer, 'A', null).dueCents).toBe(0);
  });

  it('reads lines saved in cents or whole units, and survives anything else', () => {
    expect(presentLines([{ description: 'A', quantity: 2, unitPrice: 10.5 }, { total: 5 }, null, 'x', { description: { a: 1 }, qty: 'many' }])).toEqual([
      { description: 'A', quantity: 2, unitPriceCents: 1050, totalCents: 2100 },
      { description: 'Item', quantity: null, unitPriceCents: null, totalCents: 500 },
      { description: 'Item', quantity: null, unitPriceCents: null, totalCents: null },
    ]);
    expect(presentLines(null)).toEqual([]);
    expect(presentLines({ description: 'x' })).toEqual([]);
  });
});

describe('whose invoice it is', () => {
  it('only issued customer invoices are ever shown', () => {
    const shown = ['DRAFT', 'ISSUED', 'SENT', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED', 'VOID'].filter((status) => isShownInvoice({ type: 'CUSTOMER', status }));
    expect(shown).toEqual(['ISSUED', 'SENT', 'PARTIALLY_PAID', 'PAID', 'OVERDUE']);
    for (const type of ['VENDOR', 'CREDIT_NOTE']) expect(isShownInvoice({ type, status: 'ISSUED' })).toBe(false);
  });

  it('a booking points at one traveler only when it was made for one person and sold directly', () => {
    const one = { travelerCount: 1, subAgentId: null, pilgrims: [{ pilgrimId: 'p1' }] };
    expect(soleTraveler(one)).toBe('p1');
    expect(soleTraveler({ ...one, travelerCount: 2 })).toBeNull();
    expect(soleTraveler({ ...one, travelerCount: null })).toBeNull();
    expect(soleTraveler({ ...one, subAgentId: 's1' })).toBeNull();
    expect(soleTraveler({ ...one, pilgrims: [] })).toBeNull();
    expect(soleTraveler({ ...one, pilgrims: [{ pilgrimId: 'p1' }, { pilgrimId: 'p2' }] })).toBeNull();
  });
});
