import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/** Lists and totals that must stay correct as an organization or the community grows. */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const day = (n: number) => new Date(Date.now() + n * 86_400_000);

describe('large lists: paging, latest messages, trending and dashboard totals', () => {
  let ctx: TestContext;
  let w: World;
  const startedAt = new Date();

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    for (const a of [w.travelerA, w.travelerB]) await get(a, '/social/accounts/me');
  });

  afterAll(async () => {
    if (ctx) {
      const mine = { createdAt: { gte: startedAt } };
      await ctx.prisma.notification.deleteMany({ where: { ...mine, type: 'MESSAGE' } });
      await ctx.prisma.message.deleteMany({ where: mine });
      await ctx.prisma.conversation.deleteMany({ where: mine });
      await ctx.prisma.userBlock.deleteMany({ where: { blockerUserId: w.travelerB.id } });
    }
    await ctx?.close();
  });

  const send = async (a: Actor, method: 'get' | 'post', path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    const res = await (body ? req.send(body) : req);
    if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const get = async (a: Actor, path: string) => (await send(a, 'get', path)).data;
  const post = async (a: Actor, path: string, body: Record<string, unknown>) => (await send(a, 'post', path, body)).data;

  it('hotel bookings come a page at a time, newest first, and search covers every page', async () => {
    const tag = uniq();
    const hotel = await ctx.prisma.hotel.create({ data: { tenantId: w.hotelA.tenantId, name: `Paging ${tag}`, city: 'Makkah' } as any });
    await ctx.prisma.hotelBooking.createMany({
      data: Array.from({ length: 7 }, (_, i) => ({
        tenantId: w.hotelA.tenantId, hotelId: hotel.id, guestName: i === 0 ? `Oldest 100% ${tag}` : `Guest ${i} ${tag}`,
        checkIn: day(10), checkOut: day(12), createdAt: new Date(Date.now() + i * 1000), totalAmountCents: 100n,
      })) as any,
    });
    const page = (q: string) => send(w.hotelA, 'get', `/hotels/bookings?hotelId=${hotel.id}${q}`);

    const seen: string[] = [];
    for (const p of [1, 2, 3]) {
      const res = await page(`&limit=3&page=${p}`);
      expect(res.meta).toEqual({ total: 7, page: p, limit: 3, totalPages: 3 });
      seen.push(...res.data.map((b: any) => b.guestName));
    }
    expect(seen).toEqual([6, 5, 4, 3, 2, 1].map((i) => `Guest ${i} ${tag}`).concat(`Oldest 100% ${tag}`));

    const found = await page(`&limit=3&search=${encodeURIComponent('oldest 100%')}`);
    expect([found.meta.total, found.data[0].guestName]).toEqual([1, `Oldest 100% ${tag}`]);
    expect((await page(`&search=${encodeURIComponent('%')}`)).meta.total).toBe(1);
    expect((await page('&limit=100000')).meta.limit).toBe(200);
    expect((await page('&limit=abc&page=-4')).meta).toMatchObject({ page: 1, limit: 50 });
    // Another hotel company sees none of them.
    expect((await send(w.hotelB, 'get', `/hotels/bookings?search=${tag}`)).meta.total).toBe(0);
  });

  it('any traveler can be found by full name or by id, however many there are', async () => {
    const tag = uniq();
    const add = (n: number, firstNameEn: string, lastNameEn: string) => ({
      tenantId: w.opA.tenantId, firstNameEn, lastNameEn, passportNumber: `P${tag}${n}`, createdAt: day(-n),
    });
    await ctx.prisma.pilgrim.createMany({ data: [
      ...Array.from({ length: 101 }, (_, n) => add(n, `Guest${tag}`, `Number ${n}`)),
      add(200, 'Aisha', `Khan ${tag}`), add(201, 'Aisha', `Noor ${tag}`), add(202, '100%', `Khan ${tag}`),
    ] });
    const found = async (q: string, who = w.opA) => (await get(who, `/pilgrims?limit=100&${q}`)) as { items: any[]; total: number };
    const names = (list: { items: any[] }) => list.items.map((p) => `${p.firstNameEn} ${p.lastNameEn}`).sort();

    // The newest hundred do not hold her; her full name does, in either order.
    expect(names(await found(`search=${tag}`))).not.toContain(`Aisha Khan ${tag}`);
    expect(names(await found(`search=${encodeURIComponent(`aisha khan ${tag}`)}`))).toEqual([`Aisha Khan ${tag}`]);
    expect(names(await found(`search=${encodeURIComponent(`${tag}  khan aisha`)}`))).toEqual([`Aisha Khan ${tag}`]);
    // A sign that means "anything" in a search pattern is only that sign here.
    expect(names(await found(`search=${encodeURIComponent(`% ${tag}`)}`))).toEqual([`100% Khan ${tag}`]);

    const two = (await found(`search=${encodeURIComponent(`aisha ${tag}`)}`)).items.map((p) => p.id);
    expect((await found(`ids=${two.join(',')}`)).items.map((p) => p.id).sort()).toEqual([...two].sort());
    expect((await found(`ids=${two.join(',')}`, w.opB)).total).toBe(0);
    const status = async (q: string) => (await ctx.http().get(api(`/pilgrims?${q}`)).set(bearer(w.opA))).status;
    expect(await status('ids=not-an-id')).toBe(400);
    expect(await status(`ids=${Array.from({ length: 101 }, () => randomUUID()).join(',')}`)).toBe(400);
  });

  it('dashboard totals match the rows behind them', async () => {
    const rows = await ctx.prisma.hotelBooking.findMany({ where: { tenantId: w.hotelA.tenantId } });
    const booked = rows.filter((b) => b.status !== 'CANCELLED' && b.currency === 'SAR');
    const hotels = await get(w.hotelA, '/hotels/stats');
    expect(hotels.bookings.total).toBe(rows.length);
    expect(hotels.bookedValue).toEqual({ amountCents: booked.reduce((n, b) => n + Number(b.totalAmountCents), 0), count: booked.length, currency: 'SAR' });

    const pilgrims = await ctx.prisma.pilgrim.findMany({ where: { tenantId: w.opA.tenantId, deletedAt: null }, select: { status: true } });
    const stats = await get(w.opA, '/pilgrims/stats');
    expect(stats.total).toBe(pilgrims.length);
    expect(stats.byStatus.LEAD).toBe(pilgrims.filter((p) => p.status === 'LEAD').length);

    const visas = await ctx.prisma.visaApplication.findMany({ where: { tenantId: w.opA.tenantId } });
    const value = visas.filter((v) => v.currency === 'SAR' && !['CANCELLED', 'REJECTED'].includes(v.status));
    const visa = await get(w.opA, '/compliance/visas/dashboard-stats');
    expect(visa.bookedValue).toEqual({ amountCents: value.reduce((n, v) => n + Number(v.priceCents), 0), count: value.length, currency: 'SAR' });
    expect(visa.newRequests).toBe(visas.filter((v) => v.status === 'NOT_STARTED').length);
  });

  it('saved posts are paged and their counts are live', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await post(w.travelerA, '/social/posts', { type: 'UPDATE', content: `saved ${i} ${uniq()}` });
      await post(w.travelerB, `/social/posts/${p.id}/save`, { saved: true });
      ids.unshift(p.id);
    }
    await post(w.travelerB, `/social/posts/${ids[0]}/comments`, { content: 'Useful, thank you' });
    const first = await send(w.travelerB, 'get', '/social/saved-posts?limit=2');
    expect(first.data.map((p: any) => p.id)).toEqual(ids.slice(0, 2));
    expect(first.data[0]).toMatchObject({ commentCount: 1, saveCount: 1, savedByMe: true });
    expect(first.data[1]).toMatchObject({ commentCount: 0, saveCount: 1 });
    expect(first.meta.total).toBeGreaterThanOrEqual(3);
    expect((await get(w.travelerB, '/social/saved-posts?limit=2&page=2'))[0].id).toBe(ids[2]);
  });

  it('the inbox shows the newest message that still exists in each conversation', async () => {
    const conv = await post(w.travelerA, '/social/conversations/open', { recipientUserId: w.travelerB.id });
    await post(w.travelerA, `/social/conversations/${conv.id}/messages`, { body: 'first' });
    const last = await post(w.travelerB, `/social/conversations/${conv.id}/messages`, { body: 'second' });
    const row = async (a: Actor) => (await get(a, '/social/conversations')).items.find((c: any) => c.id === conv.id);
    expect((await row(w.travelerB)).latest).toMatchObject({ id: last.id, body: 'second', isMine: true });
    expect((await row(w.travelerA)).latest).toMatchObject({ body: 'second', isMine: false });
    expect(new Date((await row(w.travelerA)).latest.createdAt).getTime()).toBe(new Date(last.createdAt).getTime());
    await ctx.prisma.message.update({ where: { id: last.id }, data: { deletedAt: new Date() } });
    expect((await row(w.travelerA)).latest).toMatchObject({ body: 'first', isMine: true });
    await ctx.prisma.message.updateMany({ where: { conversationId: conv.id }, data: { deletedAt: new Date() } });
    expect((await row(w.travelerA)).latest).toBeNull();
  });

  it('trending is ordered by engagement and never shows a removed or blocked post, even between rankings', async () => {
    const [quiet, busy] = [
      await post(w.travelerA, '/social/posts', { type: 'UPDATE', content: `quiet ${uniq()}` }),
      await post(w.travelerA, '/social/posts', { type: 'UPDATE', content: `busy ${uniq()}` }),
    ];
    const hidden = await post(w.travelerA, '/social/posts', { type: 'UPDATE', content: `mine only ${uniq()}`, visibility: 'FOLLOWER_SET' });
    for (const a of [w.travelerA, w.travelerB]) await post(a, `/social/posts/${busy.id}/react`, { type: 'LIKE', active: true });
    await post(w.travelerB, `/social/posts/${quiet.id}/react`, { type: 'LIKE', active: true });

    const trending = async (a: Actor) => (await get(a, '/social/discover/trending?limit=50')).map((p: any) => p.id);
    const ids = await trending(w.travelerB);
    expect(ids.indexOf(busy.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(busy.id)).toBeLessThan(ids.indexOf(quiet.id));
    expect(ids).not.toContain(hidden.id);

    await ctx.prisma.post.update({ where: { id: quiet.id }, data: { moderationStatus: 'REJECTED' } });
    expect(await trending(w.travelerB)).not.toContain(quiet.id);
    await post(w.travelerB, '/social/blocks', { userId: w.travelerA.id });
    expect(await trending(w.travelerB)).not.toContain(busy.id);
    expect(await trending(w.travelerA)).toContain(busy.id);
  });

  it('a name that came from outside the sign-up form is checked before the community sees it', async () => {
    const user = await ctx.prisma.user.create({
      data: { tenantId: w.travelerB.tenantId, email: `name-${uniq()}@people.test`, passwordHash: 'x', firstName: 'Fuck', lastName: randomUUID().slice(0, 8), status: 'ACTIVE' },
    });
    const conv = await post(w.travelerA, '/social/conversations/open', { recipientUserId: user.id });
    expect(conv.other.displayName).toBe('Member');
  });
});
