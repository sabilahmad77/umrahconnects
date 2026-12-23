import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'http://web.test/proxy-api/auth/google/callback';
});

import { ConfigService } from '@nestjs/config';
import { api, createTestApp, TestContext } from './app';
import { buildWorld, World } from './fixtures';
import { GoogleAuthService } from '../src/modules/auth/google.service';

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The API is already new, the website is still the old one: its form does not mention the terms. */
describe('sign-up during the release switch-over', () => {
  let ctx: TestContext;
  let w: World;
  let until: string | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    const config = ctx.app.get(ConfigService);
    const get = config.get.bind(config) as (...args: unknown[]) => unknown;
    vi.spyOn(config, 'get').mockImplementation(((key: string, ...rest: unknown[]) =>
      key === 'TERMS_SWITCHOVER_UNTIL' ? until : get(key, ...rest)) as never);
  });
  afterEach(() => (until = undefined));
  afterAll(async () => ctx?.close());

  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  /** Exactly what the old website sends. */
  const oldForm = (email: string, extra: object = {}) =>
    ctx.http().post(api('/auth/register')).send({ email, password: 'Traveler-2026', firstName: 'Old', lastName: 'Form', roleInterest: 'pilgrim', ...extra });
  const me = async (token: string) => (await ctx.http().get(api('/auth/me')).set(bearer(token))).body.data;
  const accept = (token: string, body: object = { acceptTerms: true }) => ctx.http().post(api('/auth/accept-terms')).set(bearer(token)).send(body);
  const userOf = (email: string) => ctx.prisma.user.findFirstOrThrow({ where: { email } });

  it('the old form creates an account that is asked for the terms, once', async () => {
    until = inHours(2);
    const email = `switch.${uniq()}@people.test`;
    const res = await oldForm(email);
    expect(res.status).toBe(201);
    const token = res.body.data.accessToken;
    expect((await userOf(email)).termsAcceptedAt).toBeNull();
    expect(await me(token)).toMatchObject({ termsRequired: true });

    // Acceptance works after the switch-over too, and only a clear yes counts.
    until = undefined;
    for (const body of [{}, { acceptTerms: false }, { acceptTerms: 'true' }]) expect((await accept(token, body)).status).toBe(400);
    expect(await me(token)).toMatchObject({ termsRequired: true });

    expect((await accept(token)).status).toBe(200);
    expect(await me(token)).toMatchObject({ termsRequired: false });
    const accepted = await userOf(email);
    expect(accepted.termsAcceptedAt).toBeInstanceOf(Date);
    expect(accepted.termsVersion).toBe(process.env.TERMS_VERSION ?? '2026-12');
    expect(await ctx.prisma.auditLog.count({ where: { resourceId: accepted.id, resource: 'user_terms' } })).toBe(1);

    expect((await accept(token)).status).toBe(200);
    expect((await userOf(email)).termsAcceptedAt).toEqual(accepted.termsAcceptedAt);
  });

  it('a "no" is refused, and the new form records acceptance as always', async () => {
    until = inHours(2);
    const refused = await oldForm(`no.${uniq()}@people.test`, { acceptTerms: false });
    expect([refused.status, refused.body.error.code]).toEqual([400, 'TERMS_REQUIRED']);
    expect((await oldForm(`text.${uniq()}@people.test`, { acceptTerms: 'false' })).status).toBe(400);
    const email = `yes.${uniq()}@people.test`;
    const res = await oldForm(email, { acceptTerms: true });
    expect((await userOf(email)).termsAcceptedAt).toBeInstanceOf(Date);
    expect(await me(res.body.data.accessToken)).toMatchObject({ termsRequired: false });
  });

  it.each([
    ['not set', () => undefined],
    ['over', () => inHours(-0.01)],
    ['further ahead than allowed', () => inHours(73)],
    ['unreadable', () => 'true'],
  ])('acceptance is required when the switch-over is %s', async (_name, value) => {
    until = value();
    const email = `closed.${uniq()}@people.test`;
    const res = await oldForm(email);
    expect([res.status, res.body.error.code]).toEqual([400, 'TERMS_REQUIRED']);
    expect(await ctx.prisma.user.count({ where: { email } })).toBe(0);
  });

  it('people who joined before the terms are not asked, and the answer needs a session', async () => {
    expect(await me(w.travelerB.token)).toMatchObject({ termsRequired: false });
    expect((await accept(w.travelerB.token)).status).toBe(200);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: w.travelerB.id } })).termsAcceptedAt).toBeNull();
    expect((await ctx.http().post(api('/auth/accept-terms')).send({ acceptTerms: true })).status).toBe(401);
  });

  it('a new Google account from the old website is asked too; outside the switch-over it is refused', async () => {
    const google = ctx.app.get(GoogleAuthService);
    const signIn = async (email: string, query = '') => {
      vi.spyOn(google, 'verifyCode').mockResolvedValue({ sub: `sub-${uniq()}`, email, emailVerified: true });
      const start = await ctx.http().get(api(`/auth/google/start?returnTo=/dashboard${query}`));
      const state = new URL(start.headers.location).searchParams.get('state')!;
      const cookie = String(start.headers['set-cookie']).split(';')[0];
      return (await ctx.http().get(api(`/auth/google/callback?code=c&state=${encodeURIComponent(state)}`)).set('Cookie', cookie)).headers.location;
    };
    until = inHours(2);
    const email = `g.${uniq()}@gmail.test`;
    expect(await signIn(email)).toContain('outcome=created');
    expect(await userOf(email)).toMatchObject({ termsAcceptedAt: null, termsVersion: 'PENDING' });
    expect(await signIn(`g.no.${uniq()}@gmail.test`, '&acceptTerms=false')).toContain('google_terms_required');
    until = undefined;
    expect(await signIn(`g.late.${uniq()}@gmail.test`)).toContain('google_terms_required');
  });
});
