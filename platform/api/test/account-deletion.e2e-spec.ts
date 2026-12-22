import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { bearer, buildWorld, PASSWORD, World } from './fixtures';
import { AuthService } from '../src/modules/auth/auth.service';
import { deletedEmail } from '../src/modules/auth/account-deletion.service';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { currentDbContext } from '../src/prisma/db-context';

/**
 * DELETE /auth/me — account deletion (auth-fix item 8, Play Store requirement).
 * Fresh accounts only: fixture users are shared with every other e2e file.
 */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('account deletion', () => {
  let ctx: TestContext;
  let w: World;
  let listingId = '';
  type Redaction = { redacted: number; failed: number; skipped: number; scopeDenied?: true };
  /** What the redaction mock saw when it ran: the user row (to prove it ran after the commit) and the DB scope. */
  let seen: { userId: string; deletedAt: Date | null | undefined; scope?: string; scopeUserId?: string }[] = [];
  let nextRedaction: Redaction = { redacted: 1, failed: 0, skipped: 0 };
  // B29's PaymentsService.redactCustomerRecords lives on the money branch; it is mocked here and the
  // real wiring is checked once the branches are merged. Assigned (not spied) so it works on either branch.
  const redact = vi.fn(async (userId: string): Promise<Redaction> => {
    const ctxNow = currentDbContext();
    const row = await ctx.prisma.user.findUnique({ where: { id: userId }, select: { deletedAt: true } });
    seen.push({ userId, deletedAt: row?.deletedAt, scope: ctxNow?.scope, scopeUserId: ctxNow?.userId });
    return nextRedaction;
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    (ctx.app.get(PaymentsService) as unknown as { redactCustomerRecords: typeof redact }).redactCustomerRecords = redact;
    const listing = await ctx.http().post(api('/marketplace/listings')).set(bearer(w.transportB))
      .send({ title: `Deletion coach ${uniq()}`, category: 'transport_service', priceFrom: 90 });
    expect(listing.status).toBe(201);
    listingId = listing.body.data.id;
  });
  afterAll(async () => ctx?.close());
  beforeEach(() => {
    redact.mockClear();
    seen = [];
    nextRedaction = { redacted: 1, failed: 0, skipped: 0 };
  });

  const del = (token: string, body: object = {}) =>
    ctx.http().delete(api('/auth/me')).set('Authorization', `Bearer ${token}`).send(body);

  async function traveler() {
    const email = `deleting.${uniq()}@people.test`;
    ctx.mails.length = 0;
    const reg = await ctx.http().post(api('/auth/register')).send({
      email, password: 'Delete-Me-2026', firstName: 'Dana', lastName: 'Deleting', phone: `+9665${Date.now().toString().slice(-8)}`, acceptTerms: true,
    });
    expect(reg.status).toBe(201);
    const mail = ctx.mails.find((m) => m.to === email)!;
    expect((await ctx.http().post(api('/auth/verify-email/confirm')).send({ token: tokenFromMail(mail.text) })).status).toBe(200);
    const login = await ctx.http().post(api('/auth/login')).send({ email, password: 'Delete-Me-2026' });
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
    return { email, id: user.id, ...login.body.data as { accessToken: string; refreshToken: string } };
  }

  it('needs the password, and refuses a wrong one, changing nothing', async () => {
    const t = await traveler();
    const missing = await del(t.accessToken);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('PASSWORD_REQUIRED');
    const wrong = await del(t.accessToken, { password: 'Not-My-Password-1' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('PASSWORD_INCORRECT');
    const user = await ctx.prisma.user.findUniqueOrThrow({ where: { id: t.id } });
    expect(user.deletedAt).toBeNull();
    expect(user.email).toBe(t.email);
    expect(redact).not.toHaveBeenCalled();
  });

  it('deletes: 204, every session ends, the personal data goes, and the email is free again', async () => {
    const t = await traveler();
    const res = await del(t.accessToken, { password: 'Delete-Me-2026' });
    expect(res.status).toBe(204);
    expect(String(res.headers['set-cookie'] ?? '')).toMatch(/uc_rt=;/);

    expect((await ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${t.accessToken}`)).status).toBe(401);
    expect((await ctx.http().post(api('/auth/refresh')).send({ refreshToken: t.refreshToken })).status).toBe(401);
    expect((await ctx.http().post(api('/auth/login')).send({ email: t.email, password: 'Delete-Me-2026' })).status).toBe(401);

    const user = await ctx.prisma.user.findUniqueOrThrow({ where: { id: t.id } });
    expect(user).toMatchObject({
      email: deletedEmail(t.id), phone: null, firstName: 'Deleted', lastName: 'User',
      avatarUrl: null, passwordHash: null, lastLoginIp: null, status: 'INACTIVE',
    });
    expect(user.deletedAt).toBeInstanceOf(Date);
    expect(await ctx.prisma.refreshToken.count({ where: { userId: t.id, revokedAt: null } })).toBe(0);
    expect(await ctx.prisma.userIdentity.count({ where: { userId: t.id } })).toBe(0);

    // B29: provider customers are redacted once, after the commit, in the person's own scope.
    expect(redact).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);
    expect(seen[0].userId).toBe(t.id);
    expect(seen[0].deletedAt).toBeInstanceOf(Date);
    expect(seen[0].scope === 'system' || seen[0].scopeUserId === t.id).toBe(true);

    // The person can come back later as a new account.
    expect((await ctx.http().post(api('/auth/register')).send({
      email: t.email, password: 'Back-Again-2026', firstName: 'Dana', lastName: 'Returning', acceptTerms: true,
    })).status).toBe(201);
  });

  it('writes one audit row with the user id and outcome only; no audit row of the request holds the email', async () => {
    const t = await traveler();
    const since = new Date();
    expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);

    const rows = await ctx.prisma.auditLog.findMany({ where: { occurredAt: { gte: since }, OR: [{ actorId: t.id }, { resourceId: t.id }] } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'SOFT_DELETE', resource: 'user', resourceId: t.id, actorId: t.id,
      actorEmail: null, ipAddress: null, userAgent: null, beforeState: null, afterState: null,
    });
    expect(rows[0].metadata).toMatchObject({
      outcome: 'deleted',
      paymentCustomersRedacted: 1, paymentCustomersFailed: 0, paymentCustomersSkipped: 0, paymentCustomersScopeDenied: false,
    });
    const all = await ctx.prisma.auditLog.findMany({ where: { occurredAt: { gte: since } } });
    for (const row of all) expect(JSON.stringify(row)).not.toContain(t.email);
  });

  it('a redaction that fails at the provider does not undo or block the deletion; the counts are audited (B29)', async () => {
    const t = await traveler();
    nextRedaction = { redacted: 1, failed: 1, skipped: 1 };
    const since = new Date();
    expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: t.id } })).deletedAt).toBeInstanceOf(Date);
    const [row] = await ctx.prisma.auditLog.findMany({ where: { occurredAt: { gte: since }, resourceId: t.id, action: 'SOFT_DELETE' } });
    expect(row.metadata).toMatchObject({ paymentCustomersRedacted: 1, paymentCustomersFailed: 1, paymentCustomersSkipped: 1 });
    expect(JSON.stringify(row)).not.toContain(t.email);
  });

  it('anonymises only the deleting user\'s copied contact details; other people\'s rows and every other field stay as they were', async () => {
    const t = await traveler();
    const mine = await ctx.http().post(api(`/marketplace/listings/${listingId}/bookings`)).set('Authorization', `Bearer ${t.accessToken}`)
      .send({ partySize: 2, customerName: 'Dana Deleting' });
    expect(mine.status).toBe(201);
    const theirs = await ctx.http().post(api(`/marketplace/listings/${listingId}/bookings`)).set(bearer(w.travelerB))
      .send({ partySize: 1, customerName: 'Bilal Bystander' });
    expect(theirs.status).toBe(201);
    const myInquiry = await ctx.http().post(api(`/marketplace/listings/${listingId}/inquiries`)).set('Authorization', `Bearer ${t.accessToken}`)
      .send({ message: `Is it free? ${uniq()}`, email: t.email });
    expect(myInquiry.status).toBe(201);

    const before = {
      mine: await ctx.prisma.listingBooking.findUniqueOrThrow({ where: { id: mine.body.data.id } }),
      theirs: await ctx.prisma.listingBooking.findUniqueOrThrow({ where: { id: theirs.body.data.id } }),
      inquiry: await ctx.prisma.listingInquiry.findUniqueOrThrow({ where: { id: myInquiry.body.data.id } }),
    };
    expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);

    const after = {
      mine: await ctx.prisma.listingBooking.findUniqueOrThrow({ where: { id: mine.body.data.id } }),
      theirs: await ctx.prisma.listingBooking.findUniqueOrThrow({ where: { id: theirs.body.data.id } }),
      inquiry: await ctx.prisma.listingInquiry.findUniqueOrThrow({ where: { id: myInquiry.body.data.id } }),
    };
    // Someone else's booking with the same provider: untouched, field for field.
    expect(after.theirs).toEqual(before.theirs);
    // Mine: only the copied name and contact details change; amounts, status and ownership stay.
    const { customerName, customerEmail, customerPhone, updatedAt, ...rest } = after.mine;
    const { customerName: _n, customerEmail: _e, customerPhone: _p, updatedAt: _u, ...restBefore } = before.mine;
    expect(rest).toEqual(restBefore);
    expect({ customerName, customerEmail, customerPhone }).toEqual({ customerName: 'Deleted user', customerEmail: null, customerPhone: null });
    expect(after.inquiry).toEqual({ ...before.inquiry, fromName: 'Deleted user', fromEmail: null, fromPhone: null });
  });

  it('a Google-only account deletes within 10 minutes of signing in, not later', async () => {
    const email = `google.only.${uniq()}@gmail.test`;
    const created = await ctx.prisma.user.create({
      data: {
        tenantId: w.travelerA.tenantId, email, firstName: 'Gina', lastName: 'Google', status: 'ACTIVE',
        emailVerifiedAt: new Date(), lastLoginAt: new Date(Date.now() - 20 * 60_000),
      },
    });
    const auth = ctx.app.get(AuthService);
    const load = () => ctx.prisma.user.findUniqueOrThrow({ where: { id: created.id }, include: { userRoles: { include: { role: true } }, tenant: true } });
    const stale = await auth.generateTokens(await load());
    const refused = await del(stale.accessToken);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('REAUTH_REQUIRED');

    await ctx.prisma.user.update({ where: { id: created.id }, data: { lastLoginAt: new Date() } });
    expect((await del(stale.accessToken)).status).toBe(204);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: created.id } })).email).toBe(deletedEmail(created.id));
  });

  it('the only administrator of an organization with other members must transfer it first: 409, nothing changed', async () => {
    const res = await del(w.opA.token, { password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORG_OWNER_MUST_TRANSFER');
    const admin = await ctx.prisma.user.findUniqueOrThrow({ where: { id: w.opA.id } });
    expect(admin.deletedAt).toBeNull();
    expect(admin.email).toBe(w.opA.email);
    expect((await ctx.http().get(api('/auth/me')).set(bearer(w.opA))).status).toBe(200);
  });

  it('platform accounts cannot delete themselves here', async () => {
    const res = await del(w.superAdmin.token, { password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DELETION_NOT_ALLOWED');
  });
});
