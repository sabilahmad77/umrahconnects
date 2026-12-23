import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C13, C14 and C16 as rendered: the Settings deletion card, the public deletion page,
 * the privacy policy's facts, the signup terms checkbox and the phone menu drawer.
 */
const state = vi.hoisted(() => ({ profile: null as any, user: null as any }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => '/dashboard' }));
vi.mock('../components/providers/auth-provider', () => ({ useAuthContext: () => ({ user: state.user, isLoaded: true, setUser: vi.fn(), logout: vi.fn() }) }));
vi.mock('../hooks/use-capabilities', () => ({ useCapabilities: () => ({ ready: true, can: () => false, isPlatform: false }) }));
vi.mock('../hooks/use-auth', () => ({
  useAccountProfile: () => ({ data: state.profile, isLoading: false, error: null, refetch: vi.fn() }),
  useGoogleSignInStatus: () => ({ data: { enabled: false, mode: 'google' } }),
  usePreferences: () => ({ data: undefined, isLoading: true, error: null, refetch: vi.fn() }),
  useUpdatePreferences: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
}));

import SettingsPage from '../app/(dashboard)/settings/page';
import AccountDeletionPage from '../app/account/delete/page';
import PrivacyPage from '../app/privacy/page';
import TermsPage from '../app/terms/page';
import AboutPage from '../app/about/page';
import { COMPANY } from '../lib/company';
import { DeleteAccountSection } from '../components/settings/delete-account';
import { PublicFooter } from '../components/public/public-chrome';
import { Sidebar } from '../components/layout/sidebar';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

beforeEach(() => {
  state.profile = { id: 'u1', email: 'amina@example.test', emailVerified: true, hasPassword: true, createdAt: '2026-09-18T10:00:00.000Z', identities: [] };
  state.user = { email: 'amina@example.test', displayName: 'Amina Traveler', tenantName: 'Umrah Connect Travelers', tenantSlug: 'umrah-connect-travelers', tenantType: 'OPERATOR', dashboardType: 'pilgrim', emailVerified: true };
});

describe('account deletion in Settings (C14)', () => {
  it('Settings offers deletion and links to the public explanation', () => {
    const html = renderToStaticMarkup(<SettingsPage />);
    expect(html).toContain('id="delete-account-title"');
    expect(html).toMatch(/<button[^>]*>Delete account<\/button>/);
    expect(html).toContain('href="/account/delete"');
  });

  it('says an only administrator must add another one first', () => {
    expect(renderToStaticMarkup(<DeleteAccountSection hasPassword />)).toMatch(/only administrator of an organization with other members, make another member an administrator on the Team page first/);
  });

  it('a Google-only account can delete, and is told about signing in with Google again', () => {
    const html = renderToStaticMarkup(<DeleteAccountSection hasPassword={false} />);
    expect(html).toMatch(/<button[^>]*>Delete account<\/button>/);
    expect(html).toMatch(/more than 10 minutes ago/);
    expect(renderToStaticMarkup(<DeleteAccountSection hasPassword />)).not.toMatch(/more than 10 minutes ago/);
  });

  it('a platform administrator is told why, with no button that must fail', () => {
    const html = renderToStaticMarkup(<DeleteAccountSection hasPassword isPlatform />);
    expect(html).not.toMatch(/<button[^>]*>Delete account<\/button>/);
    expect(html).toContain('can’t be deleted from Settings');
  });

  it('a 204 ends this browser’s session with the account-deleted notice, and only a success does', () => {
    const source = read('components/settings/delete-account.tsx');
    expect(source).toMatch(/await deleteAccount\(hasPassword \? password : undefined\);\s*endLocalSession\('account-deleted'\);/);
    expect(source).toMatch(/catch \(e\) \{\s*setProblem\(deletionProblem\(e\)\);/);
    expect(source).toMatch(/if \(inFlight\.current \|\| \(hasPassword && !password\)\) return;/);
  });
});

describe('public account deletion page (C14, Play web link)', () => {
  it('explains the steps without signing in and names the developer', () => {
    const html = renderToStaticMarkup(<AccountDeletionPage />);
    expect(html).toMatch(/<h1[^>]*>Delete your Umrah Connect account<\/h1>/);
    expect(html).toContain('VentraM Tech');
    expect(html).toContain('href="/settings"');
    expect(html).toContain('href="/privacy"');
    expect(html).toMatch(/another member an administrator on the Team page first/);
    expect(html).toContain('href="/contact"');
    // Google-only accounts confirm with a recent Google sign-in; they need no password.
    expect(html).toMatch(/sign\s+in with Google again/);
    expect(html).not.toMatch(/set a password/i);
  });

  it('is a public path, and the footer links to it', () => {
    expect(read('components/providers/auth-provider.tsx')).toMatch(/'\/account\/delete'/);
    expect(renderToStaticMarkup(<PublicFooter />)).toContain('href="/account/delete"');
  });
});

describe('privacy policy states what is collected (C13)', () => {
  const html = () => renderToStaticMarkup(<PrivacyPage />);
  it('names the sensitive fields, documents, messages and security logs', () => {
    for (const fact of ['passport number', 'date of birth', 'passport scans', 'direct messages', 'IP address', 'health', 'licence numbers']) {
      expect(html()).toContain(fact);
    }
    // The traveler record has no such fields; the page must not claim them.
    for (const absent of ['national ID', 'medical notes']) expect(html()).not.toContain(absent);
  });
  it('names the service providers and the deletion steps', () => {
    for (const fact of ['Vercel', 'Cloudflare R2', 'Stripe', 'Google', '“Delete account”', 'href="/account/delete"']) expect(html()).toContain(fact);
  });
  it('names the company, its address and a privacy contact', () => {
    for (const fact of [COMPANY.legalName, COMPANY.address, COMPANY.email, COMPANY.playDeveloper]) expect(html()).toContain(fact);
    for (const page of ['app/privacy/page.tsx', 'app/account/delete/page.tsx', 'app/terms/page.tsx', 'app/contact/page.tsx']) expect(read(page)).not.toContain('[FOUNDER');
    expect(html()).not.toContain('through the Contact page');
  });
});

describe('company details on public pages', () => {
  const pages = { privacy: PrivacyPage, deletion: AccountDeletionPage, terms: TermsPage, about: AboutPage };
  it.each(Object.entries(pages))('%s has no unfilled placeholder and shows the company in the footer', (_name, Page) => {
    const html = renderToStaticMarkup(<Page />);
    expect(html).not.toContain('[FOUNDER');
    expect(html).toContain(COMPANY.legalName);
    expect(html).toContain(COMPANY.address);
    expect(html).toContain(`mailto:${COMPANY.email}`);
  });
  it('the deletion page says what is removed, what is kept and that no fixed period applies', () => {
    const html = renderToStaticMarkup(<AccountDeletionPage />);
    for (const fact of ['Removed when you delete your account', 'invoice, payment and refund records', 'shown under “Deleted user”', 'no fixed date']) {
      expect(html).toContain(fact);
    }
  });
});

describe('signup requires agreeing to the terms (C14)', () => {
  const signup = read('app/signup/page.tsx');
  it('sends acceptTerms: true only after the box is ticked', () => {
    expect(signup).toContain('acceptTerms: true,');
    expect(signup).toMatch(/terms: acceptTerms && !termsRefused \? '' : 'Agree to the Terms and Privacy Policy to create an account\.'/);
    expect(signup).toMatch(/\['firstName', 'email', 'password', 'terms'\] as const\)\.find/);
  });
  it('a TERMS_REQUIRED refusal is shown on the checkbox, which takes focus', () => {
    expect(signup).toMatch(/apiErrorCode\(e\) === 'TERMS_REQUIRED'/);
    expect(signup).toMatch(/getElementById\('signup-terms'\)\?\.focus\(\)/);
    expect(signup).toMatch(/<Checkbox id="signup-terms"[\s\S]*?aria-invalid=\{!!fieldErr\('terms'\)\}/);
    expect(signup).toMatch(/<label htmlFor="signup-terms"/);
  });
  it('Google sign-up starts only after the box is ticked, and otherwise leads to it', () => {
    expect(signup).toMatch(/<GoogleButton href=\{acceptTerms \? googleStartUrl\(destination, \{ acceptTerms: true \}\) : undefined\} onClick=\{askForTerms\}/);
    expect(signup).toMatch(/const askForTerms = \(\) => \{\s*touch\('terms'\);\s*document\.getElementById\('signup-terms'\)\?\.focus\(\);/);
  });
});

describe('phone menu drawer has no collapse control (C16)', () => {
  it('the drawer renders the whole menu and no collapse button', () => {
    const html = renderToStaticMarkup(<Sidebar mobile />);
    expect(html).not.toContain('Collapse navigation');
    expect(html).not.toContain('Expand navigation');
    expect(html).toContain('Umrah Connect');
    expect(html).toContain('>Settings<');
  });
  it('the desktop sidebar keeps its collapse button', () => {
    expect(renderToStaticMarkup(<Sidebar />)).toContain('aria-label="Collapse navigation"');
  });
});
