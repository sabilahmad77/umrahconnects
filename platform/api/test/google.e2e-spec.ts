import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'http://web.test/proxy-api/auth/google/callback';
});

import * as bcrypt from 'bcryptjs';
import { api, createTestApp, TestContext } from './app';
import { bearer, buildWorld, World } from './fixtures';
import { GoogleAuthService, GoogleProfile, GoogleSignInError, MOBILE_RETURN_TO } from '../src/modules/auth/google.service';

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/**
 * Google Sign-In end to end. Only Google's token endpoint is replaced (the
 * `verifyCode` step); state, PKCE, cookies, account resolution, linking rules,
 * ticket exchange and session issuance run for real.
 */
describe('Google Sign-In (provider token exchange stubbed)', () => {
  let ctx: TestContext;
  let w: World;
  let google: GoogleAuthService;
  let nextProfile: GoogleProfile | Error;
  let lastVerifier: string | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    google = ctx.app.get(GoogleAuthService);
    vi.spyOn(google, 'verifyCode').mockImplementation(async (_code: string, verifier: string) => {
      lastVerifier = verifier;
      if (nextProfile instanceof Error) throw nextProfile;
      return nextProfile;
    });
  });
  afterAll(async () => ctx?.close());

  /** Runs start → callback and returns the redirect target. */
  const signIn = async (profile: GoogleProfile | Error, opts: { returnTo?: string; intent?: string; tamperState?: boolean; dropCookie?: boolean; acceptTerms?: boolean } = {}) => {
    nextProfile = profile;
    const qs = new URLSearchParams({
      returnTo: opts.returnTo ?? '/dashboard',
      ...(opts.intent ? { intent: opts.intent } : {}),
      ...(opts.acceptTerms === false ? {} : { acceptTerms: 'true' }),
    });
    const start = await ctx.http().get(api(`/auth/google/start?${qs}`));
    expect(start.status).toBe(302);
    const location = new URL(start.headers.location);
    if (location.hostname !== 'accounts.google.com') return { start, location };
    const cookie = String(start.headers['set-cookie']).split(';')[0];
    const state = opts.tamperState ? 'forged-state' : location.searchParams.get('state')!;
    let cb = ctx.http().get(api(`/auth/google/callback?code=auth-code&state=${encodeURIComponent(state)}`));
    if (!opts.dropCookie) cb = cb.set('Cookie', cookie);
    const res = await cb;
    expect(res.status).toBe(302);
    return { start, location, callback: new URL(res.headers.location), cookie };
  };

  const exchange = async (callback: URL) => {
    const params = new URLSearchParams(callback.hash.slice(1));
    return ctx.http().post(api('/auth/google/exchange')).send({ ticket: params.get('ticket') });
  };

  it('start redirects to Google with PKCE (S256), state, nonce and a httpOnly state cookie', async () => {
    const { start, location } = await signIn({ sub: 'x', emailVerified: true });
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('client_id')).toBe('test-client.apps.googleusercontent.com');
    expect(location.searchParams.get('redirect_uri')).toBe('http://web.test/proxy-api/auth/google/callback');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(location.searchParams.get('scope')).toBe('openid email profile');
    expect(location.searchParams.get('nonce')).toBeTruthy();
    expect(start.headers.location).not.toContain('test-client-secret');
    expect(String(start.headers['set-cookie'])).toMatch(/uc_g_state=.*HttpOnly/i);
  });

  it('a new Google account needs the terms accepted first; existing accounts do not (item 9)', async () => {
    const email = `g.terms.${uniq()}@gmail.test`;
    const sub = `sub-${uniq()}`;
    const refused = await signIn({ sub, email, emailVerified: true }, { acceptTerms: false });
    expect(refused.callback!.href).toBe('http://web.test/login?error=google_terms_required');
    expect(await ctx.prisma.user.count({ where: { email } })).toBe(0);

    const accepted = await signIn({ sub, email, emailVerified: true });
    expect(new URLSearchParams(accepted.callback!.hash.slice(1)).get('outcome')).toBe('created');
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
    expect(user.termsAcceptedAt).toBeInstanceOf(Date);
    expect(user.termsVersion).toBeTruthy();

    // A returning Google user, and a Google link to an existing account, need no acceptance.
    expect(new URLSearchParams((await signIn({ sub, email, emailVerified: true }, { acceptTerms: false })).callback!.hash.slice(1)).get('ticket')).toBeTruthy();
    const linked = await signIn({ sub: `sub-${uniq()}`, email: w.opB.email, emailVerified: true }, { acceptTerms: false });
    expect(new URLSearchParams(linked.callback!.hash.slice(1)).get('outcome')).toBe('linked');
  });

  it('acceptTerms=true is ignored for existing accounts: a returning Google user and a linked account keep their terms fields (item 9)', async () => {
    const email = `g.keep.${uniq()}@gmail.test`;
    const sub = `sub-${uniq()}`;
    await signIn({ sub, email, emailVerified: true });
    const created = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
    expect(created.termsAcceptedAt).toBeInstanceOf(Date);
    await new Promise((r) => setTimeout(r, 20));
    const again = await signIn({ sub, email, emailVerified: true }); // acceptTerms=true by default
    expect(new URLSearchParams(again.callback!.hash.slice(1)).get('ticket')).toBeTruthy();
    const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.termsAcceptedAt?.getTime()).toBe(created.termsAcceptedAt!.getTime());
    expect(after.termsVersion).toBe(created.termsVersion);

    // An existing account that never accepted through this flow stays as it was when Google is linked.
    const existing = `g.existing.${uniq()}@gmail.test`;
    const hash = await bcrypt.hash('Existing-2026', 4);
    const user = await ctx.prisma.user.create({ data: { tenantId: w.tenants.community, email: existing, passwordHash: hash, firstName: 'E', lastName: 'X', status: 'ACTIVE', emailVerifiedAt: new Date() } });
    const linked = await signIn({ sub: `sub-${uniq()}`, email: existing, emailVerified: true });
    expect(new URLSearchParams(linked.callback!.hash.slice(1)).get('outcome')).toBe('linked');
    const untouched = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(untouched.termsAcceptedAt).toBeNull();
    expect(untouched.termsVersion).toBeNull();
  });

  describe('errors in the mobile flow (returnTo=/auth/mobile) go back to the app (item 9)', () => {
    const APP = 'umrahconnect://auth/google';
    const mobile = (profile: GoogleProfile | Error, opts: { acceptTerms?: boolean } = {}) => signIn(profile, { ...opts, returnTo: MOBILE_RETURN_TO });

    it('terms required: the app gets the error code; the web flow keeps its login page', async () => {
      const profile = { sub: `sub-${uniq()}`, email: `m.terms.${uniq()}@gmail.test`, emailVerified: true };
      const app = await mobile(profile, { acceptTerms: false });
      expect(app.callback!.href).toBe(`${APP}?error=google_terms_required`);
      expect(app.callback!.hash).toBe('');
      const web = await signIn(profile, { acceptTerms: false, returnTo: '/marketplace' });
      expect(web.callback!.href).toBe('http://web.test/login?error=google_terms_required');
      expect(await ctx.prisma.user.count({ where: { email: profile.email } })).toBe(0);
    });

    it('account-resolution refusals, provider failures and unexpected errors all reach the app', async () => {
      expect((await mobile({ sub: `sub-${uniq()}`, email: `m.u.${uniq()}@gmail.test`, emailVerified: false })).callback!.href)
        .toBe(`${APP}?error=google_email_unverified`);
      expect((await mobile({ sub: `sub-${uniq()}`, email: w.superAdmin.email, emailVerified: true })).callback!.href)
        .toBe(`${APP}?error=google_privileged_account`);
      expect((await mobile(new GoogleSignInError('google_failed'))).callback!.href).toBe(`${APP}?error=google_failed`);
      // Something unexpected (here, a non-sign-in error from the token step) is still reported to the app…
      expect((await mobile(new Error('boom'))).callback!.href).toBe(`${APP}?error=google_failed`);
      // …while the web flow keeps its login page for the same failure.
      expect((await signIn(new Error('boom'))).callback!.href).toBe('http://web.test/login?error=google_failed');
    });

    it('a cancel on Google\'s screen returns to the app when the state cookie names the mobile flow', async () => {
      const start = await ctx.http().get(api(`/auth/google/start?returnTo=${encodeURIComponent(MOBILE_RETURN_TO)}&acceptTerms=true`));
      const state = new URL(start.headers.location).searchParams.get('state')!;
      const cookie = String(start.headers['set-cookie']).split(';')[0];
      const cancelled = await ctx.http().get(api(`/auth/google/callback?error=access_denied&state=${encodeURIComponent(state)}`)).set('Cookie', cookie);
      expect(cancelled.headers.location).toBe(`${APP}?error=google_cancelled`);
    });

    it('only the exact mobile returnTo selects the app; look-alikes and a forged state stay on the web', async () => {
      const profile = () => ({ sub: `sub-${uniq()}`, email: `m.like.${uniq()}@gmail.test`, emailVerified: false });
      for (const lookalike of ['/auth/mobile/', '/auth/mobile?x=1', '/auth/mobilex', '/Auth/Mobile', 'umrahconnect://auth/google', 'umrahconnect://evil']) {
        const { callback } = await signIn(profile(), { returnTo: lookalike });
        expect(callback!.href).toBe('http://web.test/login?error=google_email_unverified');
      }
      // Without a valid state cookie the API cannot tell the flow was mobile.
      expect((await signIn(profile(), { returnTo: MOBILE_RETURN_TO, tamperState: true })).callback!.href).toBe('http://web.test/login?error=google_state');
      // A link intent wins over the mobile returnTo.
      expect(GoogleAuthService.flowFor(MOBILE_RETURN_TO, 'intent')).toBe('link');
      // A google/start failure with the mobile returnTo goes to the app too.
      expect(google.errorUrl(new Error('boom'), GoogleAuthService.flowFor(MOBILE_RETURN_TO))).toBe(`${APP}?error=google_failed`);
      expect(google.errorUrl(new GoogleSignInError('google_unavailable', undefined, 'mobile'))).toBe(`${APP}?error=google_unavailable`);
    });

    it('success is unchanged: the ticket still goes to the web callback, which hands it to the app', async () => {
      const { callback } = await mobile({ sub: `sub-${uniq()}`, email: `m.ok.${uniq()}@gmail.test`, emailVerified: true });
      expect(callback!.origin + callback!.pathname).toBe('http://web.test/auth/callback');
      expect(new URLSearchParams(callback!.hash.slice(1)).get('returnTo')).toBe(MOBILE_RETURN_TO);
      expect(new URLSearchParams(callback!.hash.slice(1)).get('ticket')).toBeTruthy();
    });
  });

  it('a new verified Google user becomes a Traveler; the ticket is single-use and not in the query string', async () => {
    const email = `g.new.${uniq()}@gmail.test`;
    const { callback } = await signIn({ sub: `sub-${uniq()}`, email, emailVerified: true, givenName: 'Gina', familyName: 'Google' }, { returnTo: '/marketplace' });
    expect(callback.origin + callback.pathname).toBe('http://web.test/auth/callback');
    expect(callback.search).toBe('');
    expect(new URLSearchParams(callback.hash.slice(1)).get('returnTo')).toBe('/marketplace');
    expect(new URLSearchParams(callback.hash.slice(1)).get('outcome')).toBe('created');
    expect(lastVerifier).toMatch(/^[\w-]{64}$/);

    const res = await exchange(callback);
    expect(res.status).toBe(200);
    const me = await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${res.body.data.accessToken}`);
    expect(me.body.data.roles).toEqual(['PILGRIM']);
    expect(me.body.data.emailVerified).toBe(true);
    expect(me.body.data.hasPassword).toBe(false);
    expect(me.body.data.identities.map((i: any) => i.provider)).toEqual(['google']);
    expect((await exchange(callback)).status).toBe(401);
  });

  it('the same Google account signs in to the same user next time', async () => {
    const sub = `sub-${uniq()}`;
    const email = `g.repeat.${uniq()}@gmail.test`;
    const first = await exchange((await signIn({ sub, email, emailVerified: true })).callback!);
    const second = await exchange((await signIn({ sub, email: `changed.${email}`, emailVerified: true })).callback!);
    const id = async (t: string) => (await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${t}`)).body.data.sub;
    expect(await id(second.body.data.accessToken)).toBe(await id(first.body.data.accessToken));
  });

  it('links to an existing verified account without touching its password', async () => {
    const { callback } = await signIn({ sub: `sub-${uniq()}`, email: w.opA.email, emailVerified: true });
    expect(new URLSearchParams(callback!.hash.slice(1)).get('outcome')).toBe('linked');
    const res = await exchange(callback!);
    expect(res.status).toBe(200);
    const me = await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${res.body.data.accessToken}`);
    expect(me.body.data.sub).toBe(w.opA.id);
    expect(me.body.data.roles).toContain('OPERATOR_ADMIN');
    expect(me.body.data.hasPassword).toBe(true);
  });

  it('pre-registered unverified accounts lose their password and sessions when the real owner signs in (anti pre-hijack)', async () => {
    const email = `victim.${uniq()}@gmail.test`;
    const reg = await ctx.http().post(api('/auth/register')).send({ email, password: 'Attacker-Pass-1', firstName: 'Evil', lastName: 'Twin', acceptTerms: true });
    const attackerToken = reg.body.data.accessToken;
    await new Promise((r) => setTimeout(r, 1100));
    const { callback } = await signIn({ sub: `sub-${uniq()}`, email, emailVerified: true });
    // The web tells the person their unverified account's password was removed.
    expect(new URLSearchParams(callback!.hash.slice(1)).get('outcome')).toBe('linked_password_removed');
    const res = await exchange(callback!);
    expect(res.status).toBe(200);
    expect((await ctx.http().post(api('/auth/login')).send({ email, password: 'Attacker-Pass-1' })).status).toBe(401);
    expect((await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${attackerToken}`)).status).toBe(401);
    expect((await ctx.http().post(api('/auth/refresh')).send({ refreshToken: reg.body.data.refreshToken })).status).toBe(401);
  });

  it('the real owner taking over an unverified account also ends every sign-in method and link flow prepared before (anti pre-hijack)', async () => {
    const email = `prelinked.${uniq()}@gmail.test`;
    const other = { sub: `sub-${uniq()}`, email: `other.${uniq()}@gmail.test`, emailVerified: true };
    const reg = await ctx.http().post(api('/auth/register')).send({ email, password: 'Attacker-Pass-1', firstName: 'Evil', lastName: 'Twin', acceptTerms: true });
    const token = `Bearer ${reg.body.data.accessToken}`;
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
    const intent = async () => (await ctx.http().post(api('/auth/google/link-intent')).set('Authorization', token)).body.data.intent as string;

    const linked = await signIn(other, { intent: await intent() });
    expect(linked.callback!.href).toBe('http://web.test/settings?linked=google');
    // A second link flow is started, and a third intent issued, before the owner arrives.
    const started = await ctx.http().get(api(`/auth/google/start?intent=${await intent()}`));
    const state = new URL(started.headers.location).searchParams.get('state')!;
    const cookie = String(started.headers['set-cookie']).split(';')[0];
    const unused = await intent();
    await new Promise((r) => setTimeout(r, 1100));

    const ownerSub = `sub-${uniq()}`;
    const owner = await signIn({ sub: ownerSub, email, emailVerified: true });
    expect((await exchange(owner.callback!)).status).toBe(200);

    const subs = async () => (await ctx.prisma.userIdentity.findMany({ where: { userId: user.id } })).map((i) => i.providerSubject);
    expect(await subs()).toEqual([ownerSub]);
    nextProfile = { ...other, sub: `sub-${uniq()}` };
    const late = await ctx.http().get(api(`/auth/google/callback?code=auth-code&state=${encodeURIComponent(state)}`)).set('Cookie', cookie);
    expect(late.headers.location).toBe('http://web.test/settings?linkError=google_state');
    const lateIntent = await ctx.http().get(api(`/auth/google/start?intent=${unused}`));
    expect(lateIntent.headers.location).toBe('http://web.test/settings?linkError=google_state');
    expect(await subs()).toEqual([ownerSub]);
  });

  it('a verified account keeps its other linked Google identities when a second one is linked by email', async () => {
    const email = `keeps.${uniq()}@gmail.test`;
    const user = await ctx.prisma.user.create({ data: { tenantId: w.tenants.community, email, firstName: 'K', lastName: 'P', status: 'ACTIVE', emailVerifiedAt: new Date() } });
    await ctx.prisma.userIdentity.create({ data: { userId: user.id, provider: 'google', providerSubject: `sub-${uniq()}`, email: `second.${email}`, emailVerified: true } });
    await signIn({ sub: `sub-${uniq()}`, email, emailVerified: true });
    expect(await ctx.prisma.userIdentity.count({ where: { userId: user.id } })).toBe(2);
  });

  it('refuses unverified Google emails, ambiguous accounts, platform accounts and disabled accounts', async () => {
    const unverified = await signIn({ sub: `sub-${uniq()}`, email: `u.${uniq()}@gmail.test`, emailVerified: false });
    expect(unverified.callback!.href).toBe('http://web.test/login?error=google_email_unverified');

    const email = `dup.${uniq()}@gmail.test`;
    const hash = await bcrypt.hash('Duplicate-2026', 4);
    for (const tenantId of [w.tenants.opA, w.tenants.opB]) {
      await ctx.prisma.user.create({ data: { tenantId, email, passwordHash: hash, firstName: 'D', lastName: 'U', status: 'ACTIVE', emailVerifiedAt: new Date() } });
    }
    expect((await signIn({ sub: `sub-${uniq()}`, email, emailVerified: true })).callback!.href).toBe('http://web.test/login?error=google_account_ambiguous');

    expect((await signIn({ sub: `sub-${uniq()}`, email: w.superAdmin.email, emailVerified: true })).callback!.href)
      .toBe('http://web.test/login?error=google_privileged_account');

    const locked = `locked.${uniq()}@gmail.test`;
    await ctx.prisma.user.create({ data: { tenantId: w.tenants.community, email: locked, firstName: 'L', lastName: 'K', status: 'LOCKED' } });
    expect((await signIn({ sub: `sub-${uniq()}`, email: locked, emailVerified: true })).callback!.href).toBe('http://web.test/login?error=google_account_disabled');

    const count = await ctx.prisma.userIdentity.count({ where: { email: { in: [email, w.superAdmin.email, locked] } } });
    expect(count).toBe(0);
  });

  it('rejects forged state, a missing state cookie, provider errors and open redirects', async () => {
    const profile = { sub: `sub-${uniq()}`, email: `s.${uniq()}@gmail.test`, emailVerified: true };
    expect((await signIn(profile, { tamperState: true })).callback!.href).toBe('http://web.test/login?error=google_state');
    expect((await signIn(profile, { dropCookie: true })).callback!.href).toBe('http://web.test/login?error=google_state');
    expect((await signIn(new GoogleSignInError('google_failed'))).callback!.href).toBe('http://web.test/login?error=google_failed');
    // Cancelling on Google's screen is not a failure; other provider errors are.
    const denied = await ctx.http().get(api('/auth/google/callback?error=access_denied&state=x'));
    expect(denied.headers.location).toBe('http://web.test/login?error=google_cancelled');
    const broken = await ctx.http().get(api('/auth/google/callback?error=server_error&state=x'));
    expect(broken.headers.location).toBe('http://web.test/login?error=google_failed');

    for (const evil of ['https://evil.test/x', '//evil.test', '/\\evil.test', 'javascript:alert(1)']) {
      const { callback } = await signIn({ ...profile, sub: `sub-${uniq()}` }, { returnTo: evil });
      // No destination is forced: the web sends the account to its own workspace.
      expect(new URLSearchParams(callback!.hash.slice(1)).get('returnTo')).toBeNull();
    }
  });

  it('explicit linking from a signed-in session; a Google account cannot be linked twice', async () => {
    const sub = `sub-${uniq()}`;
    const intent = await ctx.http().post(api('/auth/google/link-intent')).set(bearer(w.hotelA));
    expect(intent.status).toBe(200);
    const linked = await signIn({ sub, email: `other.${uniq()}@gmail.test`, emailVerified: true }, { intent: intent.body.data.intent });
    expect(linked.callback!.href).toBe('http://web.test/settings?linked=google');
    expect(await ctx.prisma.userIdentity.count({ where: { userId: w.hotelA.id, providerSubject: sub } })).toBe(1);

    const again = await ctx.http().post(api('/auth/google/link-intent')).set(bearer(w.transportA));
    const stolen = await signIn({ sub, email: `other.${uniq()}@gmail.test`, emailVerified: true }, { intent: again.body.data.intent });
    // Linking failures return to account settings, where the signed-in person started.
    expect(stolen.callback!.href).toBe('http://web.test/settings?linkError=google_already_linked');

    const reused = await ctx.http().get(api(`/auth/google/start?intent=${intent.body.data.intent}`));
    expect(reused.headers.location).toBe('http://web.test/settings?linkError=google_state');

    const platform = await ctx.http().post(api('/auth/google/link-intent')).set(bearer(w.superAdmin));
    expect(platform.status).toBe(403);
    expect(platform.body.error.code).toBe('GOOGLE_NOT_ALLOWED');
  });
});
