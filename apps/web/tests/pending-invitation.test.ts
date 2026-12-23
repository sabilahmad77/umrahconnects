import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetInvitation, pendingInvitation, rememberInvitation } from '../lib/pending-invitation';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('an invitation waiting for a confirmed email', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('comes back for the account that opened it, and for nobody else', () => {
    rememberInvitation('u1', { path: '/join-organization', token: 't' });
    expect(pendingInvitation('u1')).toEqual({ path: '/join-organization', token: 't' });
    expect(pendingInvitation('u2')).toBeNull();
    expect(pendingInvitation(undefined)).toBeNull();
  });

  it('is gone after a day and once answered', () => {
    rememberInvitation('u1', { path: '/travel-plan/link', token: 't' });
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(pendingInvitation('u1')).toBeNull();
    expect(store.size).toBe(0);
    rememberInvitation('u1', { path: '/travel-plan/link', token: 't' });
    forgetInvitation();
    expect(store.size).toBe(0);
  });

  it('never leads anywhere but the invitation pages', () => {
    store.set('uc.pendingInvitation', JSON.stringify({ path: 'https://example.test', token: 't', userId: 'u1', savedAt: Date.now() }));
    expect(pendingInvitation('u1')).toBeNull();
    store.set('uc.pendingInvitation', 'not json');
    expect(pendingInvitation('u1')).toBeNull();
  });

  it('survives sign-up: the destination is carried and checked, and ending a session drops the invitation', () => {
    expect(source('app/(auth)/login/page.tsx')).toContain('`/signup?returnTo=${encodeURIComponent(returnTo)}`');
    expect(source('app/signup/page.tsx')).toContain("safeReturnPath(new URLSearchParams(window.location.search).get('returnTo'))");
    expect(source('app/signup/page.tsx')).toMatch(/const destination = returnTo \?\?[\s\S]*router\.push\(destination \?\?/);
    expect(source('lib/auth.ts')).toContain('forgetInvitation();');
  });

  it('opens the Terms and Privacy Policy beside the sign-up form, not over it', () => {
    for (const href of ['/terms', '/privacy']) expect(source('app/signup/page.tsx')).toContain(`<Link href="${href}" target="_blank"`);
  });
});
