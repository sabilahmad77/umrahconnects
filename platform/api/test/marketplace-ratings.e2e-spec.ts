import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * A seller's score is made of ratings of completed bookings, one per booking, and a seller's own
 * marketplace name is shown with the name of the organization the platform approved.
 */
type Method = 'get' | 'post' | 'put';
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('marketplace: seller names and ratings', () => {
  let ctx: TestContext;
  let w: World;
  let vendor: any;
  let listing: any;

  const call = (a: Actor | null, method: Method, path: string, body?: Record<string, unknown>) => {
    let req = ctx.http()[method](api(path));
    if (a) req = req.set(bearer(a));
    return body !== undefined ? req.send(body) : req;
  };
  const ok = async (a: Actor | null, method: Method, path: string, body?: Record<string, unknown>) => {
    const res = await call(a, method, path, body);
    if (res.status >= 300) throw new Error(`${a?.email ?? 'anon'} ${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body?.data ?? res.body;
  };
  const book = async (who: Actor, status?: 'CONFIRMED' | 'COMPLETED') => {
    const booking = await ok(who, 'post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 1, customerName: 'Fixture' });
    if (status) await ok(w.hotelA, 'put', `/marketplace/bookings/${booking.id}`, { status: 'CONFIRMED' });
    if (status === 'COMPLETED') await ok(w.hotelA, 'put', `/marketplace/bookings/${booking.id}`, { status });
    return booking;
  };
  const rate = (who: Actor, bookingId: string | undefined, rating: number, vendorId = vendor.id) =>
    call(who, 'post', `/marketplace/vendors/${vendorId}/ratings`, { rating, ...(bookingId ? { bookingId } : {}) });
  const score = async () => {
    const v = await ok(null, 'get', `/marketplace/vendors/${vendor.id}`);
    return [v.rating === null ? null : Number(v.rating), v.ratingCount, v._count.ratings];
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    vendor = await ok(w.hotelA, 'post', '/marketplace/vendors', { name: `Chosen name ${uniq()}`, type: 'HOTEL' });
    listing = await ok(w.hotelA, 'post', '/marketplace/listings', {
      title: `Room ${uniq()}`, category: 'hotel_room', priceFrom: 250, unit: 'per_person', vendorId: vendor.id,
    });
  });
  afterAll(async () => ctx?.close());

  it('shows the approved organization name with the seller name, and no organization id', async () => {
    const q = encodeURIComponent(listing.name);
    const answers = [
      (await ok(null, 'get', `/marketplace/listings?search=${q}`)).items[0].vendor,
      (await ok(null, 'get', `/marketplace/listings/${listing.id}`)).vendor,
      (await ok(w.hotelA, 'get', '/marketplace/listings/mine')).items[0].vendor,
      await ok(null, 'get', `/marketplace/vendors/${vendor.id}`),
      (await ok(null, 'get', '/marketplace/vendors')).find((v: any) => v.id === vendor.id),
    ];
    for (const v of answers) {
      expect([v.name, v.organizationName]).toEqual([vendor.name, 'fx-hotel-a']);
      expect(v).not.toHaveProperty('tenantId');
    }
    const quote = await ok(w.opA, 'post', '/marketplace/quotes', { listingId: listing.id });
    const mine = (await ok(w.opA, 'get', '/marketplace/quotes')).find((x: any) => x.id === quote.id);
    expect(mine.vendor.organizationName).toBe('fx-hotel-a');
    expect(mine.vendor).not.toHaveProperty('tenantId');
    const admin = await ok(w.superAdmin, 'get', `/admin/listings?search=${q}`);
    expect(admin.items[0].vendor.organizationName).toBe('fx-hotel-a');
  });

  it('names no organization while the platform does not have it approved', async () => {
    const where = { id: w.tenants.hotelA };
    await ctx.prisma.tenant.update({ where, data: { status: 'KYC_SUBMITTED' } });
    try {
      const v = await ok(null, 'get', `/marketplace/vendors/${vendor.id}`);
      expect([v.name, v.organizationName]).toEqual([vendor.name, null]);
    } finally {
      await ctx.prisma.tenant.update({ where, data: { status: 'ACTIVE' } });
    }
  });

  it('takes a rating only for the caller\'s own completed booking with that seller', async () => {
    const pending = await book(w.travelerA);
    const confirmed = await book(w.travelerA, 'CONFIRMED');
    const done = await book(w.travelerA, 'COMPLETED');
    expect((await rate(w.travelerA, undefined, 5)).status).toBe(400);
    expect((await rate(w.travelerA, pending.id, 5)).status).toBe(409);
    expect((await rate(w.travelerA, confirmed.id, 5)).status).toBe(409);
    expect((await rate(w.travelerB, done.id, 1)).status).toBe(404);
    const other = await ok(w.hotelB, 'post', '/marketplace/vendors', { name: `Other ${uniq()}`, type: 'HOTEL' });
    expect((await rate(w.travelerA, done.id, 5, other.id)).status).toBe(404);
    for (const bad of [0, 6, 2.5]) expect((await rate(w.travelerA, done.id, bad)).status).toBe(400);
    expect(await score()).toEqual([null, 0, 0]);
  });

  it('a member of the seller\'s organization cannot rate it', async () => {
    const own = await ctx.prisma.listingBooking.create({
      data: { listingId: listing.id, customerUserId: w.hotelA.id, customerName: 'Own', status: 'COMPLETED' },
    });
    expect((await rate(w.hotelA, own.id, 5)).status).toBe(403);
  });

  it('counts one rating per completed booking; rating again replaces it; older ratings stay out', async () => {
    const old = await ctx.prisma.vendorRating.create({
      data: { vendorId: vendor.id, tenantId: w.travelerB.tenantId, bookingRef: `user:${w.travelerB.id}`, score: 1 },
    });
    const first = await book(w.travelerA, 'COMPLETED');
    const second = await book(w.travelerA, 'COMPLETED');
    const third = await book(w.travelerB, 'COMPLETED');

    expect((await rate(w.travelerA, first.id, 2)).status).toBe(201);
    expect(await score()).toEqual([2, 1, 1]);
    expect((await rate(w.travelerA, first.id, 5)).status).toBe(201);
    expect(await score()).toEqual([5, 1, 1]);
    // Two at the same moment are both in the score.
    const both = await Promise.all([rate(w.travelerA, second.id, 4), rate(w.travelerB, third.id, 4)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await score()).toEqual([4.33, 3, 3]);
    expect(await ctx.prisma.vendorRating.findUnique({ where: { id: old.id } })).toMatchObject({ score: 1, bookingId: null });

    const mine = await ok(w.travelerA, 'get', '/marketplace/bookings/mine');
    const row = mine.find((b: any) => b.id === first.id);
    expect(row.rating).toEqual({ score: 5 });
    expect(row.listing.vendor).toEqual({ name: vendor.name, organizationName: 'fx-hotel-a' });
    // The seller's own list says nothing about who gave which score.
    const received = await ok(w.hotelA, 'get', '/marketplace/bookings');
    expect(received.find((b: any) => b.id === first.id)).not.toHaveProperty('rating');
  });

  it('refunding a completed booking afterwards does not take its rating away', async () => {
    const before = await score();
    const rated = await ctx.prisma.vendorRating.findFirstOrThrow({ where: { vendorId: vendor.id, bookingId: { not: null } } });
    await ctx.prisma.listingBooking.update({ where: { id: rated.bookingId! }, data: { status: 'REFUNDED', paymentStatus: 'REFUNDED' } });
    const another = await book(w.travelerB, 'COMPLETED');
    expect((await rate(w.travelerB, another.id, 4)).status).toBe(201);
    expect((await score())[1]).toBe((before[1] as number) + 1);
  });
});
