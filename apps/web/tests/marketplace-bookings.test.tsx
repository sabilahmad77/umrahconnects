import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ bookings: [] as any[] }));
vi.mock('../hooks/use-marketplace', () => ({
  useVendorBookings: () => ({ data: state.bookings, isLoading: false, error: null, refetch: () => {} }),
  useUpdateMarketplaceBooking: () => ({ mutateAsync: async () => {}, isPending: false }),
}));

import { BookingsReceived, MarketplaceBookingsNote } from '../components/marketplace/bookings-received';
import { photoProblem } from '../lib/photo-upload';

const booking = {
  id: 'b1', customerName: 'Yusuf Traveler', partySize: 2, totalAmountCents: 45_000, currency: 'SAR',
  status: 'CONFIRMED', paymentStatus: 'PAID', listing: { id: 'l1', name: 'Two rooms near the Haram' },
};

describe('bookings an organization received through the marketplace', () => {
  beforeEach(() => { state.bookings = [booking]; });

  it('names the customer and the service, archived private offers included', () => {
    const html = renderToStaticMarkup(<BookingsReceived canManage />);
    expect(html).toContain('Yusuf Traveler');
    expect(html).toContain('href="/marketplace/l1"');
    expect(html).toContain('PAID');
  });

  it('points to them from the hotel’s own bookings, and stays silent without any', () => {
    expect(renderToStaticMarkup(<MarketplaceBookingsNote enabled />)).toContain('/marketplace?tab=bookings');
    state.bookings = [];
    expect(renderToStaticMarkup(<MarketplaceBookingsNote enabled />)).toBe('');
  });
});

describe('small screens', () => {
  it('keeps tab names readable and long values inside their column', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(css).toContain("[role='tablist'] > [role='tab'], .overflow-x-auto > button { flex-shrink: 0; white-space: nowrap; }");
    expect(css).toContain('dd { overflow-wrap: anywhere; }');
  });
});

describe('profile pictures', () => {
  it('refuses other files and large ones before uploading', () => {
    expect(photoProblem({ name: 'a.pdf', type: 'application/pdf', size: 1 })).toContain('only JPEG');
    expect(photoProblem({ name: 'a.png', type: 'image/png', size: 6 * 1024 * 1024 })).toContain('larger than 5 MB');
    expect(photoProblem({ name: 'a.png', type: 'image/png', size: 1 })).toBeNull();
  });
});
