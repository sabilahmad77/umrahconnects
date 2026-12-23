import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { buildWorld, PASSWORD, World } from './fixtures';
import { AuthService } from '../src/modules/auth/auth.service';

/**
 * Sign-ins racing revocations (auth-fix R8, R13). The races are made deterministic by
 * changing the account between the moment the service read it and the moment it issues
 * the session — exactly the window a concurrent request would land in.
 */
describe('sign-in vs revocation races', () => {
  let ctx: TestContext;
  let w: World;
  let auth: AuthService;
  const loadUser = (id: string) =>
    ctx.prisma.user.findUniqueOrThrow({ where: { id }, include: { userRoles: { include: { role: true } }, tenant: true } });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    auth = ctx.app.get(AuthService);
  });
  afterAll(async () => ctx?.close());

  it('a sign-in whose account was read before a sign-out-everywhere is refused (R8)', async () => {
    const snapshot = await loadUser(w.travelerA.id);
    await new Promise((r) => setTimeout(r, 1100));
    await auth.revokeAllSessions(w.travelerA.id);
    await expect(auth.generateTokens(snapshot)).rejects.toMatchObject({
      response: { code: 'SIGN_IN_SUPERSEDED' },
    });
    expect(await ctx.prisma.refreshToken.count({ where: { userId: w.travelerA.id, revokedAt: null } })).toBe(0);
  });

  it('a sign-in whose account was read before a password change is refused (R8)', async () => {
    const snapshot = await loadUser(w.travelerA.id);
    await ctx.prisma.user.update({ where: { id: w.travelerA.id }, data: { passwordHash: `${snapshot.passwordHash}-changed` } });
    try {
      await expect(auth.generateTokens(snapshot)).rejects.toMatchObject({ response: { code: 'SIGN_IN_SUPERSEDED' } });
    } finally {
      await ctx.prisma.user.update({ where: { id: w.travelerA.id }, data: { passwordHash: snapshot.passwordHash } });
    }
  });

  it('a sign-in whose account was suspended meanwhile is refused (R8)', async () => {
    const snapshot = await loadUser(w.travelerA.id);
    await ctx.prisma.user.update({ where: { id: w.travelerA.id }, data: { status: 'INACTIVE' } });
    try {
      await expect(auth.generateTokens(snapshot)).rejects.toMatchObject({ response: { code: 'SIGN_IN_SUPERSEDED' } });
    } finally {
      await ctx.prisma.user.update({ where: { id: w.travelerA.id }, data: { status: snapshot.status } });
    }
  });

  it('an unchanged account still signs in, and a revocation after it ends that session too', async () => {
    const tokens = await auth.generateTokens(await loadUser(w.travelerA.id));
    expect(tokens.refreshToken).toBeTruthy();
    await new Promise((r) => setTimeout(r, 1100));
    await auth.revokeAllSessions(w.travelerA.id);
    expect((await ctx.http().post(api('/auth/refresh')).send({ refreshToken: tokens.refreshToken })).status).toBe(401);
  });

  it('a refresh racing another device\'s cut-off issues an access token that is valid (R13)', async () => {
    const login = await ctx.http().post(api('/auth/login')).send({ email: w.financeA.email, password: PASSWORD });
    expect(login.status).toBe(200);
    await new Promise((r) => setTimeout(r, 1100));

    // Another device's reuse moves the cut-off after this refresh read the account.
    const real = (auth as any).loadUser.bind(auth);
    const spy = vi.spyOn(auth as any, 'loadUser').mockImplementationOnce(async (where: unknown) => {
      const user = await real(where);
      await ctx.prisma.user.update({ where: { id: user.id }, data: { sessionsRevokedAt: AuthService.revocationInstant() } });
      return user;
    });
    try {
      const refreshed = await ctx.http().post(api('/auth/refresh')).send({ refreshToken: login.body.data.refreshToken });
      expect(refreshed.status).toBe(200);
      const me = await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${refreshed.body.data.accessToken}`);
      expect(me.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });
});
