import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as bcrypt from 'bcryptjs';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, PASSWORD, World } from './fixtures';
import { RbacService } from '../src/modules/rbac/rbac.service';

/** Who hears about what: each action is made through the API, then the inboxes are read. */
type Method = 'get' | 'post' | 'put' | 'delete';
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('notifications reach the people they concern', () => {
  let ctx: TestContext;
  let w: World;
  let second: Actor; // a colleague of opA with the same role
  let start: Date;

  const ok = async (a: Actor | null, method: Method, path: string, body?: Record<string, unknown>) => {
    let req = ctx.http()[method](api(path));
    if (a) req = req.set(bearer(a));
    const res = await (body !== undefined ? req.send(body) : req);
    if (res.status >= 300) throw new Error(`${a?.email ?? 'anon'} ${method.toUpperCase()} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body?.data ?? res.body;
  };
  /** Titles and links received since the test began, oldest first. */
  const inbox = async (a: Actor) =>
    (await ctx.prisma.notification.findMany({ where: { recipientId: a.id, createdAt: { gte: start } }, orderBy: { createdAt: 'asc' } }))
      .map((n) => `${n.title} → ${n.link}`);

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    const email = `second-${uniq()}@op-a.test`;
    const u = await ctx.prisma.user.create({
      data: { tenantId: w.tenants.opA, email, passwordHash: await bcrypt.hash(PASSWORD, 4), firstName: 'Second', lastName: 'Admin', status: 'ACTIVE', emailVerifiedAt: new Date() },
    });
    await ctx.app.get(RbacService).grantSystemRole(u.id, 'OPERATOR_ADMIN');
    const res = await ctx.http().post(api('/auth/login')).send({ email, password: PASSWORD });
    second = { id: u.id, email, tenantId: w.tenants.opA, token: res.body.data.accessToken, refreshToken: '' };
  });
  beforeEach(() => { start = new Date(); });
  afterAll(async () => ctx?.close());

  it('marketplace: seller and customer hear of inquiry, reply, booking, confirmation and payment', async () => {
    const name = `Quiet room ${uniq()}`;
    const vendor = await ok(w.hotelB, 'post', '/marketplace/vendors', { name: `Seller ${uniq()}`, type: 'HOTEL' });
    const listing = await ok(w.hotelB, 'post', '/marketplace/listings', { title: name, category: 'hotel_room', priceFrom: 300, pricingModel: 'PER_PERSON', vendorId: vendor.id });
    const page = `/marketplace/${listing.id}`;
    // A member who left first in the organization's history used to receive all of this.
    const gone = await ctx.prisma.user.create({
      data: { tenantId: w.tenants.hotelB, email: `gone-${uniq()}@hotel-b.test`, firstName: 'Gone', lastName: 'Member', status: 'INACTIVE', deletedAt: new Date(), createdAt: new Date('2020-01-01') },
    });

    const inquiry = await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/inquiries`, { message: 'Is breakfast included?' });
    await ok(w.hotelB, 'put', `/marketplace/inquiries/${inquiry.id}`, { response: 'Yes, every day.' });
    const booking = await ok(w.travelerA, 'post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 2 });
    await ok(w.hotelB, 'put', `/marketplace/bookings/${booking.id}`, { status: 'CONFIRMED' });
    const checkout = await ok(w.travelerA, 'post', '/payments/checkout', { listingBookingId: booking.id });
    await ok(w.travelerA, 'post', `/payments/checkout/${checkout.paymentId}/sandbox-complete`, {});

    expect(await inbox(w.hotelB)).toEqual([
      `New inquiry on "${name}" → ${page}`, `New booking for "${name}" → ${page}`, `Payment received → ${page}`,
    ]);
    expect(await inbox(w.travelerA)).toEqual([
      `Reply to your inquiry about "${name}" → ${page}`, 'Your booking is confirmed → /my-bookings', 'Your payment was received → /my-bookings',
    ]);
    const paid = await ctx.prisma.notification.findFirstOrThrow({ where: { recipientId: w.travelerA.id, type: 'PAYMENT_RECEIVED' }, orderBy: { createdAt: 'desc' } });
    expect(paid.body).toBe(`SAR 600.00 for "${name}".`);
    expect(await ctx.prisma.notification.count({ where: { recipientId: gone.id } })).toBe(0);
  });

  it('requests: every provider whose offer was not chosen is told', async () => {
    const request = await ok(w.travelerA, 'post', '/marketplace/requests', { serviceType: 'HOTEL', title: `Two rooms ${uniq()}` });
    const chosen = await ok(w.hotelA, 'post', `/marketplace/requests/${request.id}/offers`, { priceCents: 125_050, title: 'Deluxe' });
    await ok(w.hotelB, 'post', `/marketplace/requests/${request.id}/offers`, { priceCents: 130_000, title: 'Suite' });
    await ok(w.travelerA, 'post', `/marketplace/requests/${request.id}/offers/${chosen.id}/accept`, {});
    expect(await inbox(w.hotelA)).toEqual([`Your offer was accepted → /requests/${request.id}`]);
    expect(await inbox(w.hotelB)).toEqual([`Offer not accepted → /requests/${request.id}`]);
    const offer = await ctx.prisma.notification.findFirstOrThrow({ where: { recipientId: w.travelerA.id, createdAt: { gte: start } }, orderBy: { createdAt: 'asc' } });
    expect(offer.body).toBe('Deluxe, SAR 1,250.50');
  });

  it('organization records: nobody is told of their own action; the linked traveler hears of the status, without the reason', async () => {
    const pilgrim = await ok(second, 'post', '/pilgrims', { firstName: 'Amina', lastName: 'Rahman', email: w.travelerB.email, passportNumber: `N-${uniq()}`, nationality: 'PK' });
    await ok(second, 'post', `/pilgrims/${pilgrim.id}/account-links`, {});
    const mail = [...ctx.mails].reverse().find((m) => m.to === w.travelerB.email.toLowerCase())!;
    await ok(w.travelerB, 'post', '/travelers/me/links/accept', { token: tokenFromMail(mail.text) });
    const pkg = await ok(second, 'post', '/packages', { name: `P ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
    const booking = await ok(second, 'post', '/bookings', { packageId: pkg.id, pilgrimIds: [pilgrim.id] });
    expect(await inbox(second)).toEqual([`A traveler accepted your invitation → /pilgrims/${pilgrim.id}`]);

    await ok(w.opA, 'put', `/bookings/${booking.id}/status`, { status: 'CONFIRMED' });
    const visa = await ok(second, 'post', '/compliance/visas', { pilgrimId: pilgrim.id, regulatorySystem: 'NUSUK_MASAR', visaType: 'UMRAH' });
    await ok(second, 'put', `/compliance/visas/${visa.id}/submit`);
    await ok(w.opA, 'put', `/compliance/visas/${visa.id}/reject`, { reason: 'Internal: photo unreadable' });

    expect((await inbox(second)).slice(1)).toEqual([`Booking confirmed → /bookings/${booking.id}`, `Visa rejected → /compliance/${visa.id}`]);
    expect(await inbox(w.travelerB)).toEqual([
      'Your trip booking is confirmed → /travel-plan', 'Your visa application was submitted → /travel-plan', 'Your visa application was rejected → /travel-plan',
    ]);
    const told = await ctx.prisma.notification.findMany({ where: { recipientId: w.travelerB.id, createdAt: { gte: start } } });
    expect(JSON.stringify(told)).not.toContain('photo unreadable');
    // Other files share this traveler and expect no linked trips.
    await ctx.prisma.pilgrimAccountLink.deleteMany({ where: { pilgrimId: pilgrim.id } });
  });

  it('a former colleague is told they were removed and hears nothing more; the team does', async () => {
    const pkg = await ok(second, 'post', '/packages', { name: `P ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
    const booking = await ok(second, 'post', '/bookings', { packageId: pkg.id, pilgrimIds: [] });
    await ok(w.opA, 'delete', `/organization/members/${second.id}`);
    await ok(w.staffA, 'put', `/bookings/${booking.id}/status`, { status: 'CONFIRMED' });
    expect(await inbox(second)).toEqual(['You are no longer a member of fx-operator-a → /travel-plan']);
    expect(await inbox(w.opA)).toEqual([`Booking confirmed → /bookings/${booking.id}`]);
  });

  it('the first email is in the language of the browser that signed up', async () => {
    for (const [header, subject] of [['ar-QA,ar;q=0.9,en;q=0.5', 'تأكيد بريدك'], ['fr-FR,fr;q=0.9', 'Confirm your']]) {
      const email = `lang-${uniq()}@people.test`;
      const res = await ctx.http().post(api('/auth/register')).set('accept-language', header)
        .send({ email, password: PASSWORD, firstName: 'New', lastName: 'Person', acceptTerms: true });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(ctx.mails.find((m) => m.to === email)?.subject).toContain(subject);
    }
  });

  it('platform administrators get one unread notice of waiting website messages, and none for the newsletter', async () => {
    await ctx.prisma.notification.deleteMany({ where: { recipientId: w.superAdmin.id } });
    await ok(null, 'post', '/inquiries', { type: 'NEWSLETTER', email: `n-${uniq()}@people.test` });
    expect(await inbox(w.superAdmin)).toEqual([]);
    for (let i = 0; i < 2; i++) await ok(null, 'post', '/inquiries', { type: 'CONTACT', email: `c-${uniq()}@people.test`, message: 'Hello' });
    expect(await inbox(w.superAdmin)).toEqual(['New message from the website → /admin-inquiries']);
  });
});
