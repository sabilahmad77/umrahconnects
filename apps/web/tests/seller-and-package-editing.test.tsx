import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../components/providers/auth-provider', () => ({ useAuthContext: () => ({ user: { tenantName: 'Al Noor Hotels', tenantType: 'VENDOR_HOTEL', email: 'owner@example.test' } }) }));
vi.mock('../hooks/use-marketplace', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useCreateVendor: () => ({ isPending: false }), useUpdateVendor: () => ({ isPending: false }), useRespondInquiry: () => ({ isPending: false }), useRespondQuote: () => ({ isPending: false }),
}));
vi.mock('../components/ui/system', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ModalSurface: ({ title, children }: any) => <div aria-label={title}>{children}</div>,
}));

import { InquiryList } from '../components/marketplace/listing-detail';
import { RespondQuoteForm, SellerProfileForm } from '../components/marketplace/seller-workspace';
import { PackageModal } from '../components/packages/packages-view';
import { conversionLink } from '../components/requests/request-detail';

describe('editing what was already created', () => {
  it('opens a seller profile with its saved details, not the organization defaults', () => {
    const html = renderToStaticMarkup(<SellerProfileForm vendor={{ id: 'v1', name: 'Zamzam Suites', type: 'VENDOR_TRANSPORT', city: 'Makkah', email: 'desk@example.test', phone: null }} />);
    for (const text of ['value="Zamzam Suites"', 'value="Makkah"', 'value="desk@example.test"', '<option value="TRANSPORT" selected="">', 'Save changes']) expect(html).toContain(text);
    expect(html).not.toContain('owner@example.test');
    expect(renderToStaticMarkup(<SellerProfileForm />)).toContain('Create seller profile');
  });

  it('opens a package with its saved price, in its own currency', () => {
    const html = renderToStaticMarkup(<PackageModal initial={{ id: 'p1', name: 'Winter Umrah', tripType: 'HAJJ', basePriceCents: '1200050', currency: 'USD', durationDays: 14, maxCapacity: 40 }} onClose={() => {}} onSave={async () => {}} pending={false} />);
    for (const text of ['value="Winter Umrah"', 'value="12000.50"', 'Adult price (USD)', 'value="14"', 'value="40"', 'Save changes']) expect(html).toContain(text);
  });

  it('names the listing an inquiry is about when several listings are mixed', () => {
    const query = { data: [{ id: 'q1', message: 'Is breakfast included?', status: 'NEW', listing: { id: 'l1', name: 'Family room' } }], isLoading: false, error: null, refetch: vi.fn() };
    expect(renderToStaticMarkup(<InquiryList query={query} canManage showListing />)).toContain('href="/marketplace/l1"');
    expect(renderToStaticMarkup(<InquiryList query={query} canManage />)).not.toContain('Family room');
  });

  it('tells the seller when the sender has no account and will not see the response', () => {
    const query = (fromUserId: string | null) => ({ data: [{ id: 'q1', message: 'Hello', status: 'NEW', fromUserId }], isLoading: false, error: null, refetch: vi.fn() });
    expect(renderToStaticMarkup(<InquiryList query={query(null)} canManage />)).toContain('also reply by email or phone');
    expect(renderToStaticMarkup(<InquiryList query={query('u1')} canManage />)).not.toContain('also reply by email or phone');
  });

  it('opens a quote with the price and date already sent, so a new price does not lose them', () => {
    const quote = { id: 'q1', offeredPriceCents: 38050, validUntil: new Date(2027, 0, 5, 23, 59, 59).toISOString(), notes: 'Two coaches', currency: 'USD' };
    const html = renderToStaticMarkup(<RespondQuoteForm quote={quote} onDone={() => {}} />);
    for (const text of ['value="380.50"', 'value="2027-01-05"', 'Two coaches']) expect(html).toContain(text);
  });

  it('leads each side of a converted offer to its own page', () => {
    expect(conversionLink({ kind: 'LISTING_BOOKING' }, true)?.href).toBe('/my-bookings');
    expect(conversionLink({ kind: 'VISA_APPLICATION', resultId: 'v1' }, false)?.href).toBe('/compliance/v1');
    expect(conversionLink({ kind: 'VISA_APPLICATION', resultId: 'v1' }, true)).toBeNull();
  });
});
