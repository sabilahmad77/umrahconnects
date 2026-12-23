import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../hooks/use-marketplace', () => ({ useRateSeller: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('../components/ui/system', () => ({
  Alert: ({ children }: any) => <div role="alert">{children}</div>,
  Button: ({ children, disabled }: any) => <button disabled={disabled}>{children}</button>,
  Dialog: ({ title, description, children }: any) => <div><h2>{title}</h2><p>{description}</p>{children}</div>,
}));

import { mayRateSeller, RateSellerDialog } from '../components/my-bookings/rate-seller';
import { sellerLabel, sellerOrganization } from '../components/marketplace/listing-rules';

const booking = {
  id: 'b1', status: 'COMPLETED',
  listing: { vendorId: 'v1', name: 'Family room', vendor: { name: 'Zamzam Suites', organizationName: 'Al Noor Hotels' } },
};

describe('rating a seller', () => {
  it('is offered only for a completed booking', () => {
    expect(mayRateSeller(booking)).toBe(true);
    for (const status of ['PENDING', 'CONFIRMED', 'PAID', 'CANCELLED', 'REFUNDED']) expect(mayRateSeller({ ...booking, status })).toBe(false);
  });

  it('names the seller and its organization, and cannot be saved without a score', () => {
    const fresh = renderToStaticMarkup(<RateSellerDialog booking={booking} onClose={() => {}} />);
    expect(fresh).toContain('Zamzam Suites (Al Noor Hotels) · Family room');
    expect(fresh).toContain('<button disabled="">Save rating</button>');
    expect(fresh).not.toContain('checked=""');
    const again = renderToStaticMarkup(<RateSellerDialog booking={{ ...booking, rating: { score: 4 } }} onClose={() => {}} />);
    expect(again).toMatch(/<input[^>]*checked=""[^>]*value="4"|<input[^>]*value="4"[^>]*checked=""/);
    expect(again).toContain('<button>Save rating</button>');
  });
});

describe('seller names', () => {
  it('adds the approved organization only when it says something new', () => {
    expect(sellerLabel(booking.listing.vendor)).toBe('Zamzam Suites (Al Noor Hotels)');
    expect(sellerOrganization({ name: 'Al Noor Hotels', organizationName: ' al noor hotels' })).toBeNull();
    expect(sellerLabel({ name: 'Zamzam Suites', organizationName: null })).toBe('Zamzam Suites');
  });
});
