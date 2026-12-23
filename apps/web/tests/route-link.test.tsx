/** Links between areas: shown to people who may open the page, and a way back from the public site. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteLink } from '@/components/layout/route-link';
import { PublicHeader } from '@/components/public/public-chrome';

const auth = vi.hoisted(() => ({ value: { user: null as any, isLoaded: true } }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuthContext: () => auth.value }));

const finance = {
  permissions: ['finance:invoice:read', 'finance:report:read'],
  tenantType: 'OPERATOR', tenantSlug: 'an-agency', tenantStatus: 'ACTIVE', dashboardType: 'finance',
};
afterEach(() => { auth.value = { user: null, isLoaded: true }; });

describe('a link to another area', () => {
  it('opens a page the person may open', () => {
    auth.value.user = finance;
    expect(renderToStaticMarkup(<RouteLink href="/finance">Invoices</RouteLink>)).toContain('href="/finance"');
  });

  it('is replaced by plain text, or nothing, when the page would be refused', () => {
    auth.value.user = finance;
    expect(renderToStaticMarkup(<RouteLink href="/bookings/1" fallback="Linked to a booking">Open</RouteLink>)).toBe('Linked to a booking');
    expect(renderToStaticMarkup(<RouteLink href="/compliance">Visa cases</RouteLink>)).toBe('');
  });
});

describe('the public site’s header', () => {
  it('leads a signed-in person back to their workspace', () => {
    auth.value.user = finance;
    const html = renderToStaticMarkup(<PublicHeader />);
    expect(html).toContain('href="/finance-dashboard"');
    expect(html).not.toContain('href="/login"');
  });

  it('offers a visitor sign-in and registration', () => {
    const html = renderToStaticMarkup(<PublicHeader />);
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/signup"');
  });
});
