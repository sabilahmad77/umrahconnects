import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ finance: true, params: undefined as any, items: [] as any[], currencies: [] as any[] }));
vi.mock('../hooks/use-capabilities', () => ({ useCapabilities: () => ({ can: (c: string) => c !== 'platform:finance:read' || state.finance }) }));
vi.mock('../hooks/use-admin', () => ({
  useAdminTenants: () => ({ data: { items: [{ id: 't1', name: 'Al Noor Travel' }] } }),
  useAdminBookings: (params: any) => { state.params = params; return { data: { items: state.items, total: state.items.length, totalPages: 1 }, refetch: vi.fn() }; },
  useAdminFinance: () => ({ data: { currencies: state.currencies }, refetch: vi.fn() }),
}));

import { AdminBookingsView } from '../components/admin/admin-bookings-view';

const booking = {
  id: 'b1', tenantId: 't1', tenantName: 'Al Noor Travel', bookingRef: 'UC-2026-00001', status: 'PARTIALLY_PAID', currency: 'USD',
  totalAmountCents: 150050, paidAmountCents: 50000, travelers: 3, departureDate: '2027-01-05T00:00:00.000Z', returnDate: '2027-01-15T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z', package: { name: 'Winter Umrah', tripType: 'UMRAH' },
};
const totals = (currency: string, receivedCents: number) => ({ currency, receivedCents, returnedCents: 100, netCents: receivedCents - 100, payments: 1, outstandingCents: 0, openInvoices: 0 });

describe('platform bookings page', () => {
  beforeEach(() => { state.finance = true; state.items = [booking]; state.currencies = [totals('SAR', 20000), totals('USD', 30000)]; });

  it('names the organization, links to it and shows amounts in the booking currency', () => {
    const html = renderToStaticMarkup(<AdminBookingsView />);
    expect(html).toContain('href="/admin-tenants/t1"');
    for (const text of ['UC-2026-00001', 'Winter Umrah', 'USD 1,500.50', 'USD 500.00', 'Partially Paid', '5 Jan 2027 – 15 Jan 2027']) expect(html).toContain(text);
  });

  it('keeps currencies apart in the money totals', () => {
    const html = renderToStaticMarkup(<AdminBookingsView />);
    for (const text of ['SAR 200.00', 'SAR 199.00', 'USD 300.00', 'USD 299.00']) expect(html).toContain(text);
    expect(html).not.toContain('500.00</dd>');
  });

  it('leaves the money out for an account that may not read it', () => {
    state.finance = false;
    expect(renderToStaticMarkup(<AdminBookingsView />)).not.toContain('Money across all organizations');
  });

  it('opens for one organization, and says when nothing matches', () => {
    state.items = [];
    const html = renderToStaticMarkup(<AdminBookingsView initialTenantId="t1" />);
    expect(state.params.tenantId).toBe('t1');
    expect(html).toContain('No bookings match this view');
  });
});
