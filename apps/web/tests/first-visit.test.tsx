/** What a new account sees first: the right next page, lists that say what to do, dates everyone reads alike. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GettingStarted } from '@/components/dashboard/getting-started';
import { calendarDate, momentDate } from '@/lib/dates';
import { withNewForm } from '@/hooks/use-open-from-link';
import {
  forgetSignupInterest,
  organizationTypeFor,
  organizationTypeFromSearch,
  registerOrganizationPath,
  rememberSignupInterest,
  signupInterest,
} from '@/lib/signup-interest';

const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/components/providers/auth-provider', () => ({
  useAuthContext: () => ({ user: { permissions: auth.permissions, tenantType: 'VENDOR_HOTEL', tenantSlug: 'a-hotel', tenantStatus: 'ACTIVE', dashboardType: 'hotel' }, isLoaded: true }),
}));

describe('the choice made at sign-up', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  it('sends a company to registering its organization, with its type chosen', () => {
    expect(organizationTypeFor('hotel')).toBe('VENDOR_HOTEL');
    expect(registerOrganizationPath('VENDOR_HOTEL')).toBe('/onboarding?type=VENDOR_HOTEL');
    expect(organizationTypeFromSearch('?type=VENDOR_HOTEL')).toBe('VENDOR_HOTEL');
  });

  it('leaves travelers and finance staff on their own page', () => {
    expect(organizationTypeFor('pilgrim')).toBeUndefined();
    expect(organizationTypeFor('finance')).toBeUndefined();
  });

  it('ignores a type the form does not offer', () => {
    expect(organizationTypeFromSearch('?type=PLATFORM')).toBeNull();
    expect(organizationTypeFromSearch('')).toBeNull();
  });

  it('is remembered for that account only, until its organization exists', () => {
    rememberSignupInterest('mona', 'VENDOR_VISA');
    expect(signupInterest('mona')).toBe('VENDOR_VISA');
    expect(signupInterest('someone-else')).toBeNull();
    expect(signupInterest(undefined)).toBeNull();
    forgetSignupInterest();
    expect(signupInterest('mona')).toBeNull();
  });
});

describe('getting started', () => {
  it('links every step and marks the finished ones in words', () => {
    auth.permissions = ['hotel:allotment:read'];
    const html = renderToStaticMarkup(
      <GettingStarted title="Set up your hotel" steps={[
        { title: 'Add your hotel', detail: 'Its name.', href: withNewForm('/hotels'), done: true },
        { title: 'Add its rooms', detail: 'Its rooms.', href: '/hotels', done: false },
      ]} />,
    );
    expect(html).toContain('href="/hotels?new=1"');
    expect(html.match(/· done/g)).toHaveLength(1);
  });

  it('leaves out a step whose page the person may not open', () => {
    auth.permissions = ['hotel:allotment:read'];
    const html = renderToStaticMarkup(
      <GettingStarted title="Set up your hotel" steps={[
        { title: 'Add your hotel', detail: 'Its name.', href: '/hotels' },
        { title: 'Invite your colleagues', detail: 'Their own accounts.', href: '/team' },
      ]} />,
    );
    expect(html).toContain('Add your hotel');
    expect(html).not.toContain('Invite your colleagues');
  });
});

describe('dates', () => {
  it('name the month, so day and month cannot be mixed up', () => {
    expect(calendarDate('2026-11-12T00:00:00.000Z')).toBe('12 Nov 2026');
    expect(momentDate(new Date(2026, 10, 12, 9))).toBe('12 Nov 2026');
  });

  it('are never written in the browser’s own format', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const offenders = ['app', 'components'].flatMap((d) => files(join(__dirname, '..', d))).filter((f) => {
      const source = readFileSync(f, 'utf8');
      return /toLocale(Date|Time)String\((\)|undefined)/.test(source) || /new Date\([^()]*\)\.toLocaleString\(\)/.test(source);
    });
    expect(offenders).toEqual([]);
  });
});
