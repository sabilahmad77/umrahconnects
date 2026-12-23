import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { bearer, buildWorld, PASSWORD, World } from './fixtures';
import { AuthService } from '../src/modules/auth/auth.service';
import { deletedEmail } from '../src/modules/auth/account-deletion.service';
import { StorageService } from '../src/modules/storage/storage.service';
import { ORG_ADMIN_ROLE_BY_TENANT_TYPE } from '../src/modules/rbac/catalog';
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
  // Mocked to watch when and how it is called; one test below runs the real one.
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

  it('the real payment clean-up can read the person\'s own payment customers after the account is closed', async () => {
    const t = await traveler();
    await ctx.prisma.paymentCustomer.create({ data: { userId: t.id, provider: 'sandbox', providerCustomerId: `cus_${uniq()}` } });
    redact.mockImplementationOnce((userId) => PaymentsService.prototype.redactCustomerRecords.call(ctx.app.get(PaymentsService), userId));
    expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);
    const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resourceId: t.id, action: 'SOFT_DELETE' } });
    expect(row.metadata).toMatchObject({ paymentCustomersRedacted: 1, paymentCustomersFailed: 0, paymentCustomersSkipped: 0, paymentCustomersScopeDenied: false });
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
    const { customerName, customerEmail, customerPhone, updatedAt: _u0, ...rest } = after.mine;
    const { customerName: _n, customerEmail: _e, customerPhone: _p, updatedAt: _u, ...restBefore } = before.mine;
    expect(rest).toEqual(restBefore);
    expect({ customerName, customerEmail, customerPhone }).toEqual({ customerName: 'Deleted user', customerEmail: null, customerPhone: null });
    expect(after.inquiry).toEqual({ ...before.inquiry, fromName: 'Deleted user', fromEmail: null, fromPhone: null });
  });

  it('removes the blocks the person made and keeps the blocks others placed on them', async () => {
    const t = await traveler();
    await ctx.prisma.userBlock.createMany({
      data: [
        { blockerUserId: t.id, blockedUserId: w.travelerB.id },
        { blockerUserId: w.travelerB.id, blockedUserId: t.id },
      ],
    });
    expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);
    expect(await ctx.prisma.userBlock.count({ where: { blockerUserId: t.id } })).toBe(0);
    expect(await ctx.prisma.userBlock.count({ where: { blockerUserId: w.travelerB.id, blockedUserId: t.id } })).toBe(1);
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
    const { org, people: [only] } = await organization(1);
    await ctx.prisma.user.create({ data: { tenantId: org.id, email: `colleague.${uniq()}@people.test`, firstName: 'Org', lastName: 'Colleague', status: 'ACTIVE' } });
    const before = await ctx.prisma.user.findUniqueOrThrow({ where: { id: only.id } });
    const res = await del(only.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORG_OWNER_MUST_TRANSFER');
    expect(await ctx.prisma.user.findUniqueOrThrow({ where: { id: only.id } })).toEqual(before);
    expect((await ctx.http().get(api('/auth/me')).set({ Authorization: `Bearer ${only.token}` })).status).toBe(200);
  });

  /** A fresh organization with `admins` administrators, and an access token for each. */
  async function organization(admins: number) {
    const tag = uniq();
    const org = await ctx.prisma.tenant.create({
      data: { slug: `leaving-${tag}`, name: `Leaving ${tag}`, type: 'OPERATOR', status: 'ACTIVE', email: `org.${tag}@people.test`, country: 'SA' },
    });
    const role = await ctx.prisma.role.findFirstOrThrow({ where: { name: ORG_ADMIN_ROLE_BY_TENANT_TYPE.OPERATOR, tenantId: null } });
    const auth = ctx.app.get(AuthService);
    const people = [];
    for (let i = 0; i < admins; i++) {
      const { id } = await ctx.prisma.user.create({
        data: {
          tenantId: org.id, email: `admin${i}.${tag}@people.test`, firstName: 'Org', lastName: `Admin${i}`, status: 'ACTIVE',
          emailVerifiedAt: new Date(), lastLoginAt: new Date(), userRoles: { create: { roleId: role.id } },
        },
      });
      const user = await ctx.prisma.user.findUniqueOrThrow({ where: { id }, include: { userRoles: { include: { role: true } }, tenant: true } });
      people.push({ id, token: (await auth.generateTokens(user)).accessToken });
    }
    return { org, people };
  }
  const media = (ownerUserId: string, tenantId: string) => {
    const name = `${Date.now()}-${Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}.png`;
    return ctx.prisma.mediaObject.create({
      data: {
        ownerUserId, tenantId, storageKey: `media/${name}`, url: `/uploads/${name}`, driver: ctx.app.get(StorageService).driver,
        mimeType: 'image/png', sizeBytes: 1, checksum: 'x',
      },
    });
  };

  it('two administrators leaving at the same moment: one goes, the other must stay while members remain', async () => {
    const { org, people } = await organization(2);
    await ctx.prisma.user.create({ data: { tenantId: org.id, email: `staff.${uniq()}@people.test`, firstName: 'S', lastName: 'T', status: 'ACTIVE' } });
    const statuses = (await Promise.all(people.map((p) => del(p.token)))).map((r) => r.status).sort();
    expect(statuses).toEqual([204, 409]);
  });

  describe('the only member of an organization', () => {
    async function shop() {
      const { org, people } = await organization(1);
      const vendor = await ctx.prisma.vendor.create({
        data: { tenantId: org.id, type: 'OPERATOR', status: 'VERIFIED', name: org.name, email: org.email, country: 'SA' },
      });
      const listing = await ctx.prisma.listing.create({
        data: { vendorId: vendor.id, type: 'other', name: 'Guided visit', priceCents: BigInt(5_000), attributes: {}, imageUrls: [] },
      });
      return { org, owner: people[0], listing };
    }
    type Shop = Awaited<ReturnType<typeof shop>>;
    const invoiceRef = () => `INV-${uniq()}`;

    it.each<[string, (s: Shop) => Promise<unknown>, (s: Shop) => Promise<unknown>]>([
      [
        'bookings (1)',
        ({ org }) => ctx.prisma.booking.create({ data: { tenantId: org.id, bookingRef: `UC-${uniq()}`, status: 'CONFIRMED', totalAmountCents: BigInt(1) } }),
        ({ org }) => ctx.prisma.booking.updateMany({ where: { tenantId: org.id }, data: { status: 'CANCELLED' } }),
      ],
      [
        'marketplace bookings (1)',
        ({ listing }) => ctx.prisma.listingBooking.create({ data: { listingId: listing.id, customerName: 'Waiting', status: 'PENDING' } }),
        ({ listing }) => ctx.prisma.listingBooking.updateMany({ where: { listingId: listing.id }, data: { status: 'COMPLETED' } }),
      ],
      [
        'unpaid customer invoices (1)',
        ({ org }) => ctx.prisma.invoice.create({ data: { tenantId: org.id, invoiceRef: invoiceRef(), status: 'SENT', issuedToName: 'C', subtotalCents: BigInt(1), totalCents: BigInt(1) } }),
        ({ org }) => ctx.prisma.invoice.updateMany({ where: { tenantId: org.id }, data: { status: 'VOID' } }),
      ],
      [
        'payments in progress, on hold or in dispute (1)',
        ({ org }) => ctx.prisma.payment.create({ data: { tenantId: org.id, amountCents: BigInt(1), currency: 'SAR', gateway: 'stripe', idempotencyKey: uniq(), status: 'DISPUTED', gatewayStatus: 'DISPUTE_OPEN' } }),
        ({ org }) => ctx.prisma.payment.updateMany({ where: { tenantId: org.id }, data: { gatewayStatus: 'DISPUTE_LOST' } }),
      ],
      [
        // A refund that was sent and never answered.
        'payments in progress, on hold or in dispute (1)',
        async ({ org }) => {
          const p = await ctx.prisma.payment.create({ data: { tenantId: org.id, amountCents: BigInt(2), currency: 'SAR', gateway: 'stripe', idempotencyKey: uniq(), status: 'COMPLETED' } });
          return ctx.prisma.paymentTransaction.create({ data: { tenantId: org.id, paymentId: p.id, provider: 'stripe', type: 'REFUND_ATTEMPT', amountCents: BigInt(1), status: 'PENDING' } });
        },
        ({ org }) => ctx.prisma.paymentTransaction.updateMany({ where: { tenantId: org.id, type: 'REFUND_ATTEMPT' }, data: { status: 'FAILED' } }),
      ],
    ])('cannot leave with open %s; can once it is closed', async (named, open, close) => {
      const s = await shop();
      await open(s);
      const refused = await del(s.owner.token);
      expect([refused.status, refused.body.error.code]).toEqual([409, 'ORG_HAS_OPEN_WORK']);
      expect(refused.body.error.message).toContain(named);
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: s.owner.id } })).deletedAt).toBeNull();
      expect((await ctx.prisma.listing.findUniqueOrThrow({ where: { id: s.listing.id } })).status).toBe('PUBLISHED');
      await close(s);
      expect((await del(s.owner.token)).status).toBe(204);
    });

    it('leaves nothing on sale: listings are archived and offers that could become a booking are withdrawn', async () => {
      const { org, owner, listing } = await shop();
      const request = (status: 'OPEN' | 'FULFILLED', requirements: object = {}) =>
        ctx.prisma.marketplaceRequest.create({
          data: { tenantId: w.travelerB.tenantId, travelerId: w.travelerB.id, serviceType: 'OTHER', title: 'Need a guide', status, requirements },
        });
      const offer = async (req: { id: string }, status: 'PENDING' | 'ACCEPTED') => {
        const o = await ctx.prisma.requestOffer.create({ data: { requestId: req.id, providerId: owner.id, title: 'Offer', priceCents: BigInt(1), status } });
        if (status === 'ACCEPTED') await ctx.prisma.marketplaceRequest.update({ where: { id: req.id }, data: { acceptedOfferId: o.id } });
        return o;
      };
      const accepted = await request('FULFILLED');
      const converted = await request('FULFILLED', { _conversion: { kind: 'LISTING_BOOKING' } });
      const offers = [await offer(await request('OPEN'), 'PENDING'), await offer(accepted, 'ACCEPTED'), await offer(converted, 'ACCEPTED')];

      expect((await del(owner.token)).status).toBe(204);
      expect(await ctx.prisma.listing.findUniqueOrThrow({ where: { id: listing.id } })).toMatchObject({ status: 'ARCHIVED', isActive: false });
      expect((await ctx.http().post(api(`/marketplace/listings/${listing.id}/bookings`)).set(bearer(w.travelerB)).send({ partySize: 1 })).status).toBe(404);
      const after = await Promise.all(offers.map((o) => ctx.prisma.requestOffer.findUniqueOrThrow({ where: { id: o.id } })));
      expect(after.map((o) => o.status)).toEqual(['WITHDRAWN', 'WITHDRAWN', 'ACCEPTED']);
      expect(await ctx.prisma.marketplaceRequest.findUniqueOrThrow({ where: { id: accepted.id } })).toMatchObject({ status: 'OPEN', acceptedOfferId: null });
      const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resourceId: owner.id, action: 'SOFT_DELETE' } });
      expect(row.metadata).toMatchObject({ listingsTakenDown: 1, offersWithdrawn: 2 });
      expect(row.tenantId).toBe(org.id);
    });

    it('a booking or an accepted offer landing at the same moment never outlives the organization', async () => {
      for (let i = 0; i < 12; i++) {
        const { owner, listing } = await shop();
        const req = await ctx.prisma.marketplaceRequest.create({
          data: { tenantId: w.travelerB.tenantId, travelerId: w.travelerB.id, serviceType: 'OTHER', title: 'Need a guide', status: 'OPEN' },
        });
        const o = await ctx.prisma.requestOffer.create({ data: { requestId: req.id, providerId: owner.id, title: 'Offer', priceCents: BigInt(1) } });
        const http = (path: string, body: object = {}) => ctx.http().post(api(path)).set(bearer(w.travelerB)).send(body);
        const [gone, booked, accepted] = await Promise.all([
          del(owner.token),
          http(`/marketplace/listings/${listing.id}/bookings`, { partySize: 1 }),
          http(`/marketplace/requests/${req.id}/offers/${o.id}/accept`),
        ]);
        expect([gone.status, booked.status].sort(), `round ${i}`).toEqual(gone.status === 204 ? [204, 404] : [201, 409]);
        expect(accepted.status, `round ${i}`).not.toBe(500);
        if (gone.status !== 204) continue;
        expect((await ctx.prisma.requestOffer.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('WITHDRAWN');
        expect((await ctx.prisma.marketplaceRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('OPEN');
      }
    });

    it('a member who is not alone may leave while the organization has open bookings', async () => {
      const { org, people } = await organization(2);
      await ctx.prisma.booking.create({ data: { tenantId: org.id, bookingRef: `UC-${uniq()}`, status: 'CONFIRMED', totalAmountCents: BigInt(1) } });
      expect((await del(people[0].token)).status).toBe(204);
    });
  });

  describe('what others would still act on', () => {
    const bearerOf = (token: string) => ({ Authorization: `Bearer ${token}` });
    const request = (travelerId: string, data: object = {}) =>
      ctx.prisma.marketplaceRequest.create({
        data: { tenantId: w.tenants.community, travelerId, serviceType: 'OTHER', title: 'Need a guide', status: 'OPEN', ...data },
      });
    const offerBy = async (providerId: string, req: { id: string }, status: 'PENDING' | 'ACCEPTED' = 'PENDING', title = 'Offer') => {
      const o = await ctx.prisma.requestOffer.create({ data: { requestId: req.id, providerId, title, priceCents: BigInt(1), status } });
      if (status === 'ACCEPTED') await ctx.prisma.marketplaceRequest.update({ where: { id: req.id }, data: { status: 'FULFILLED', acceptedOfferId: o.id } });
      return o;
    };
    const offerNow = (id: string) => ctx.prisma.requestOffer.findUniqueOrThrow({ where: { id } });
    const requestNow = (id: string) => ctx.prisma.marketplaceRequest.findUniqueOrThrow({ where: { id } });
    const staffRole = () => ctx.prisma.role.findFirstOrThrow({ where: { tenantId: null, name: 'OPERATOR_STAFF' } });

    it('offers go to an administrator who stays, who can go on with them', async () => {
      const { people: [leaving, staying] } = await organization(2);
      const req = await request(w.travelerB.id);
      const offers = [await offerBy(leaving.id, req), await offerBy(leaving.id, await request(w.travelerB.id), 'ACCEPTED')];
      expect((await del(leaving.token)).status).toBe(204);
      for (const o of offers) expect(await offerNow(o.id)).toMatchObject({ providerId: staying.id, status: o.status });
      expect((await ctx.http().get(api(`/marketplace/requests/${req.id}`)).set(bearerOf(staying.token))).status).toBe(200);
      const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resourceId: leaving.id, action: 'SOFT_DELETE' } });
      expect(row.metadata).toMatchObject({ offersHandedOver: 2, offersWithdrawn: 0 });
    });

    it('a trip group keeps an owner: an administrator who stays, unless it has another one', async () => {
      const { org, people: [leaving, staying] } = await organization(2);
      const group = (members: { userId: string; role: string }[], enrolledCount = 0) =>
        ctx.prisma.tripGroup.create({
          data: { tenantId: org.id, name: 'Trip', capacity: 10, enrolledCount, members: { create: members } },
        });
      const lastOwner = await group([{ userId: leaving.id, role: 'OWNER' }]);
      const successorEnrolled = await group([{ userId: leaving.id, role: 'OWNER' }, { userId: staying.id, role: 'MEMBER' }, { userId: w.travelerB.id, role: 'MEMBER' }], 2);
      const twoOwners = await group([{ userId: leaving.id, role: 'OWNER' }, { userId: w.travelerB.id, role: 'OWNER' }]);
      expect((await del(leaving.token)).status).toBe(204);

      const now = async (id: string) => {
        const g = await ctx.prisma.tripGroup.findUniqueOrThrow({ where: { id }, include: { members: true } });
        return { enrolled: g.enrolledCount, owners: g.members.filter((m) => m.role === 'OWNER').map((m) => m.userId) };
      };
      expect(await now(lastOwner.id)).toEqual({ enrolled: 0, owners: [staying.id] });
      expect(await now(successorEnrolled.id)).toEqual({ enrolled: 1, owners: [staying.id] });
      expect(await now(twoOwners.id)).toEqual({ enrolled: 0, owners: [w.travelerB.id] });
    });

    it('what providers were told no longer quotes the title of a request; other notices stay as they were', async () => {
      const t = await traveler();
      const mine = await request(t.id, { title: 'Suite for "Dana" $1' });
      const other = await request(w.travelerB.id, { title: 'Suite for Dana' });
      const notice = (requestId: string, title: string, type: 'REQUEST_OFFER_ACCEPTED' | 'REQUEST_OFFER_REJECTED', wording: string) =>
        ctx.prisma.notification.create({ data: { recipientId: w.opB.id, type, title: 'Offer', body: wording.replace('%', () => `"${title}"`), data: { requestId } } });
      const notices = [
        await notice(mine.id, mine.title, 'REQUEST_OFFER_ACCEPTED', 'Your offer on % was accepted.'),
        await notice(mine.id, 'An earlier title', 'REQUEST_OFFER_REJECTED', 'Your offer on % was not selected.'),
        await notice(mine.id, mine.title, 'REQUEST_OFFER_ACCEPTED', 'A booking was generated for %.'),
        await notice(other.id, other.title, 'REQUEST_OFFER_ACCEPTED', 'Your offer on % was accepted.'),
      ];
      expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);
      const bodies = await Promise.all(notices.map(async (n) => (await ctx.prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).body));
      expect(bodies).toEqual([
        'Your offer on "Other request" was accepted.',
        'Your offer on "Other request" was not selected.',
        'A booking was generated for "Other request".',
        'Your offer on "Suite for Dana" was accepted.',
      ]);
    });

    it('without an administrator who stays, offers are withdrawn and the traveler can choose again', async () => {
      const { org, people: [leaving] } = await organization(1);
      await ctx.prisma.userRole.updateMany({ where: { userId: leaving.id }, data: { roleId: (await staffRole()).id } });
      await ctx.prisma.user.create({ data: { tenantId: org.id, email: `staff.${uniq()}@people.test`, firstName: 'Org', lastName: 'Staff', status: 'ACTIVE' } });
      const req = await request(w.travelerB.id);
      const o = await offerBy(leaving.id, req, 'ACCEPTED');
      expect((await del(leaving.token)).status).toBe(204);
      expect((await offerNow(o.id)).status).toBe('WITHDRAWN');
      expect(await requestNow(req.id)).toMatchObject({ status: 'OPEN', acceptedOfferId: null });
    });

    it('open visa tickets lose their assignee; finished ones keep the link without the name; a colleague\'s stay as they were', async () => {
      const { org, people: [leaving, staying] } = await organization(2);
      const ticket = (assigneeId: string, status: 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED') =>
        ctx.prisma.visaServiceRequest.create({
          data: { tenantId: org.id, ticketNumber: `T${uniq()}`.slice(0, 28), subject: 'Passport scan', status, assigneeId, assigneeName: 'Org Admin' },
        });
      const tickets = [await ticket(leaving.id, 'IN_PROGRESS'), await ticket(leaving.id, 'RESOLVED'), await ticket(leaving.id, 'CLOSED'), await ticket(staying.id, 'IN_PROGRESS')];
      expect((await del(leaving.token)).status).toBe(204);
      const after = await Promise.all(tickets.map((t) => ctx.prisma.visaServiceRequest.findUniqueOrThrow({ where: { id: t.id } })));
      expect(after.map((t) => [t.status, t.assigneeId, t.assigneeName])).toEqual([
        ['IN_PROGRESS', null, null],
        ['RESOLVED', leaving.id, 'Deleted user'],
        ['CLOSED', leaving.id, 'Deleted user'],
        ['IN_PROGRESS', staying.id, 'Org Admin'],
      ]);
    });

    it('invitations the person sent, and those sent to their verified address, are gone; others stay', async () => {
      const { org, people: [leaving, staying] } = await organization(2);
      const t = await traveler();
      const invite = async (invitedBy: string, invitedEmail: string, tenantId = org.id) =>
        ctx.prisma.organizationInvitation.create({
          data: {
            tenantId, invitedBy, invitedEmail, roleId: (await staffRole()).id, tokenHash: `${uniq()}${uniq()}${uniq()}`.padEnd(64, '0').slice(0, 64),
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        });
      const sent = await invite(leaving.id, `one.${uniq()}@people.test`);
      const other = await invite(staying.id, `two.${uniq()}@people.test`);
      const received = [await invite(staying.id, t.email), await invite(w.opA.id, t.email, w.tenants.opA)];
      const left = async (rows: { id: string }[]) => ctx.prisma.organizationInvitation.count({ where: { id: { in: rows.map((r) => r.id) } } });

      expect((await del(leaving.token)).status).toBe(204);
      expect([await left([sent]), await left([other]), await left(received)]).toEqual([0, 1, 2]);
      expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);
      expect([await left(received), await left([other])]).toEqual([0, 1]);
      const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resourceId: t.id, action: 'SOFT_DELETE' } });
      expect(row.metadata).toMatchObject({ invitationsReceivedRemoved: 2, invitationsReceivedFailed: false });
    });

    it('the person\'s own requests close with their offers and lose the free text; a converted one keeps its booking', async () => {
      const t = await traveler();
      const text = { title: 'Room for Dana', description: 'Call me', requirements: { notes: 'Ask for Dana' } };
      const conversion = { kind: 'LISTING_BOOKING', id: 'b1' };
      const open = await request(t.id, text);
      const accepted = await request(t.id, text);
      const converted = await request(t.id, { ...text, requirements: { ...text.requirements, _conversion: conversion } });
      const bystander = await request(w.travelerB.id, text);
      const offers = [
        await offerBy(w.transportB.id, open, 'PENDING', 'Offer for Room for Dana'),
        await offerBy(w.transportB.id, accepted, 'ACCEPTED'),
        await offerBy(w.transportB.id, converted, 'ACCEPTED'),
        await offerBy(w.transportB.id, bystander),
      ];
      expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);

      const gone = { title: 'Other request', description: null };
      expect(await requestNow(open.id)).toMatchObject({ ...gone, status: 'CLOSED', requirements: {} });
      expect(await requestNow(accepted.id)).toMatchObject({ ...gone, status: 'CLOSED', acceptedOfferId: null, requirements: {} });
      expect(await requestNow(converted.id)).toMatchObject({ ...gone, status: 'FULFILLED', acceptedOfferId: offers[2].id, requirements: { _conversion: conversion } });
      expect(await requestNow(bystander.id)).toMatchObject({ ...text, status: 'OPEN' });
      const after = await Promise.all(offers.map((o) => offerNow(o.id)));
      expect(after.map((o) => [o.status, o.title])).toEqual([
        ['REJECTED', 'Offer for Other request'], ['REJECTED', 'Offer'], ['ACCEPTED', 'Offer'], ['PENDING', 'Offer'],
      ]);
    });

    it('an offer landing while the traveler\'s account closes never reopens the request', async () => {
      for (let i = 0; i < 8; i++) {
        const t = await traveler();
        const req = await request(t.id);
        const [gone, offered] = await Promise.all([
          del(t.accessToken, { password: 'Delete-Me-2026' }),
          ctx.http().post(api(`/marketplace/requests/${req.id}/offers`)).set(bearer(w.transportB)).send({ title: 'Coach', priceCents: 500 }),
        ]);
        expect(gone.status, `round ${i}`).toBe(204);
        expect([201, 400], `round ${i}`).toContain(offered.status);
        expect((await requestNow(req.id)).status, `round ${i}`).toBe('CLOSED');
        expect(await ctx.prisma.requestOffer.count({ where: { requestId: req.id, status: 'PENDING' } }), `round ${i}`).toBe(0);
      }
    });
  });

  it('images the organization still shows stay; the person\'s own images go', async () => {
    const { org, people } = await organization(2);
    const [leaving] = people;
    const shown = await media(leaving.id, org.id);
    const own = await media(leaving.id, org.id);
    await ctx.prisma.tripGroup.create({ data: { tenantId: org.id, name: 'Kept cover', capacity: 10, coverUrl: shown.url } });
    expect((await del(leaving.token)).status).toBe(204);
    expect((await ctx.prisma.mediaObject.findUniqueOrThrow({ where: { id: shown.id } })).deletedAt).toBeNull();
    expect((await ctx.prisma.mediaObject.findUniqueOrThrow({ where: { id: own.id } })).deletedAt).toBeInstanceOf(Date);
  });

  it('a storage failure is counted, and the payment provider clean-up and the audit row still happen', async () => {
    const t = await traveler();
    await media(t.id, w.travelerA.tenantId);
    const broken = vi.spyOn(ctx.app.get(StorageService), 'deleteObject').mockRejectedValue(new Error('storage is down'));
    try {
      expect((await del(t.accessToken, { password: 'Delete-Me-2026' })).status).toBe(204);
    } finally {
      broken.mockRestore();
    }
    expect(redact).toHaveBeenCalledTimes(1);
    const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resourceId: t.id, action: 'SOFT_DELETE' } });
    expect(row.metadata).toMatchObject({ mediaRemoved: 0, mediaFailed: 1 });
  });

  it('platform accounts cannot delete themselves here', async () => {
    const res = await del(w.superAdmin.token, { password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DELETION_NOT_ALLOWED');
  });
});
