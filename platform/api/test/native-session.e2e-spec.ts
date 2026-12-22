import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { api, createTestApp, TestContext, tokenFromMail } from './app';

/**
 * Session delivery to the mobile app and the auth routes' cross-site guard, over HTTP
 * (auth-fix R6, R9, R10). The app sends `X-UC-Client: native` and no Origin; React Native
 * replays any cookie it stored, so these tests send a stale refresh cookie the way an app
 * that onboarded before R10 would.
 */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const NATIVE = { 'X-UC-Client': 'native' };
const setCookies = (res: { headers: Record<string, unknown> }) => ([] as string[]).concat((res.headers['set-cookie'] as string[]) ?? []);

describe('native sessions and the cross-site guard', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx?.close());

  async function verifiedNativeTraveler() {
    const email = `native.${uniq()}@people.test`;
    ctx.mails.length = 0;
    const reg = await ctx.http().post(api('/auth/register')).set(NATIVE).send({
      email, password: 'Native-2026', firstName: 'Nadia', lastName: 'Native', acceptTerms: true,
    });
    expect(reg.status).toBe(201);
    const mail = ctx.mails.find((m) => m.to === email)!;
    expect((await ctx.http().post(api('/auth/verify-email/confirm')).send({ token: tokenFromMail(mail.text) })).status).toBe(200);
    return { email, reg };
  }

  it('a native sign-up gets its refresh token in the body and no cookie', async () => {
    const { reg } = await verifiedNativeTraveler();
    expect(reg.body.data.refreshToken).toBeTruthy();
    expect(setCookies(reg).some((c) => /^uc_rt=/.test(c))).toBe(false);
  });

  it('a browser-like request that claims to be native gets no body token (R9)', async () => {
    const { email } = await verifiedNativeTraveler();
    for (const browser of [{ 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Mode': 'cors' }, { Origin: 'http://web.test' }]) {
      const res = await ctx.http().post(api('/auth/login')).set({ ...NATIVE, ...browser }).send({ email, password: 'Native-2026' });
      expect(res.status, JSON.stringify(browser)).toBe(200);
      // test/env.ts keeps AUTH_REFRESH_TOKEN_IN_BODY=true for the legacy suites; the browser path is
      // the one that sets the cookie, so the cookie proves the native path was not taken.
      expect(setCookies(res).some((c) => /^uc_rt=.+HttpOnly/i.test(c)), JSON.stringify(browser)).toBe(true);
    }
  });

  it('onboarding delivers a native session like sign-in: body token, no cookie (R10)', async () => {
    const { reg } = await verifiedNativeTraveler();
    const created = await ctx.http().post(api('/onboarding/organization')).set(NATIVE)
      .set('Authorization', `Bearer ${reg.body.data.accessToken}`)
      .send({ type: 'VENDOR_TRANSPORT', name: 'Native Coaches', country: 'SA', slug: `native-coaches-${uniq()}` });
    expect(created.status).toBe(201);
    expect(created.body.data.tokens.refreshToken).toBeTruthy();
    expect(setCookies(created).some((c) => /^uc_rt=/.test(c))).toBe(false);
  });

  it('a native user who onboarded with a stale cookie refreshes twice, past the grace, and stays signed in (R9)', async () => {
    const { reg } = await verifiedNativeTraveler();
    const created = await ctx.http().post(api('/onboarding/organization')).set(NATIVE)
      .set('Authorization', `Bearer ${reg.body.data.accessToken}`)
      .send({ type: 'VENDOR_TRANSPORT', name: 'Stale Cookie Coaches', country: 'SA', slug: `stale-coaches-${uniq()}` });
    expect(created.status).toBe(201);
    const first: string = created.body.data.tokens.refreshToken;
    // What an app that onboarded before R10 still has in its cookie store.
    const staleCookie = `uc_rt=${encodeURIComponent(reg.body.data.refreshToken)}`;

    const r1 = await ctx.http().post(api('/auth/refresh')).set(NATIVE).set('Cookie', staleCookie).send({ refreshToken: first });
    expect(r1.status).toBe(200);
    const second: string = r1.body.data.refreshToken;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(setCookies(r1).some((c) => /^uc_rt=;/.test(c) || /^uc_rt=.*Expires=Thu, 01 Jan 1970/i.test(c))).toBe(true);

    // The app's next refresh comes after the access token expires, well past the 5-minute grace.
    await ctx.prisma.refreshToken.update({ where: { tokenHash: hash(first) }, data: { rotatedAt: new Date(Date.now() - 20 * 60_000) } });
    await new Promise((r) => setTimeout(r, 1100));
    const r2 = await ctx.http().post(api('/auth/refresh')).set(NATIVE).set('Cookie', staleCookie).send({ refreshToken: second });
    expect(r2.status).toBe(200);
    expect(r2.body.data.refreshToken).toBeTruthy();

    const me = await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${r2.body.data.accessToken}`);
    expect(me.status).toBe(200);
  });

  describe('cross-site guard (R6)', () => {
    const routes: Array<[string, object]> = [
      ['/auth/login', { email: 'nobody@people.test', password: 'Whatever-2026' }],
      ['/auth/register', { email: `x.${uniq()}@people.test`, password: 'Whatever-2026', firstName: 'X', lastName: 'Y', acceptTerms: true }],
      ['/auth/refresh', { refreshToken: 'x'.repeat(40) }],
      ['/auth/logout', {}],
      ['/auth/google/exchange', { ticket: 'x'.repeat(40) }],
    ];

    it.each(routes)('%s refuses another site with 403 CROSS_SITE_REQUEST', async (path, body) => {
      const evil = await ctx.http().post(api(path)).set('Origin', 'https://evil.example').send(body);
      expect(evil.status).toBe(403);
      expect(evil.body.error.code).toBe('CROSS_SITE_REQUEST');
      const crossSite = await ctx.http().post(api(path)).set('Sec-Fetch-Site', 'cross-site').send(body);
      expect(crossSite.status).toBe(403);
    });

    it('a cross-site logout leaves the session alone', async () => {
      const { email } = await verifiedNativeTraveler();
      const login = await ctx.http().post(api('/auth/login')).set(NATIVE).send({ email, password: 'Native-2026' });
      const refreshToken = login.body.data.refreshToken;
      const forced = await ctx.http().post(api('/auth/logout')).set('Origin', 'https://evil.example').send({ refreshToken });
      expect(forced.status).toBe(403);
      expect((await ctx.http().post(api('/auth/refresh')).set(NATIVE).send({ refreshToken })).status).toBe(200);
    });

    it('our own web origin, and Origin: null from a same-origin page, still work', async () => {
      const { email } = await verifiedNativeTraveler();
      const ours = await ctx.http().post(api('/auth/login')).set('Origin', 'http://web.test').send({ email, password: 'Native-2026' });
      expect(ours.status).toBe(200);
      const noReferrerPage = await ctx.http().post(api('/auth/login'))
        .set({ Origin: 'null', 'Sec-Fetch-Site': 'same-origin' }).send({ email, password: 'Native-2026' });
      expect(noReferrerPage.status).toBe(200);
    });
  });
});
