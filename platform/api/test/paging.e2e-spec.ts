import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/** Rows created or scheduled at the same moment have no order of their own; without one, a page can repeat a row and another is never shown. */
describe('paging through rows of the same moment', () => {
  let ctx: TestContext;
  let w: World;
  const COUNT = 70;
  const moment = new Date('2026-06-01T08:00:00Z');

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());

  const everyPage = async (a: Actor, path: string) => {
    const ids: string[] = [];
    for (let page = 1; page <= 4; page++) {
      const res = await ctx.http().get(api(`${path}?page=${page}&limit=20`)).set(bearer(a));
      expect(res.status).toBe(200);
      ids.push(...res.body.data.items.map((x: any) => x.id));
    }
    return ids;
  };

  it('visa applications: every one is reached exactly once, newest id first', async () => {
    await ctx.prisma.visaApplication.deleteMany({ where: { tenantId: w.tenants.visaA } });
    await ctx.prisma.visaApplication.createMany({
      data: Array.from({ length: COUNT }, (_, i) => ({ tenantId: w.tenants.visaA, applicantName: `Applicant ${i}`, visaType: 'UMRAH', regulatorySystem: 'NUSUK_MASAR' as const, createdAt: moment })),
    });
    const ids = await everyPage(w.visaA, '/compliance/visas');
    expect(ids).toEqual([...new Set(ids)].sort().reverse());
    expect(ids).toHaveLength(COUNT);
  });

  it('notifications: every one is reached exactly once', async () => {
    await ctx.prisma.notification.deleteMany({ where: { recipientId: w.travelerA.id } });
    await ctx.prisma.notification.createMany({
      data: Array.from({ length: COUNT }, (_, i) => ({ recipientId: w.travelerA.id, type: 'SYSTEM' as const, title: `Notice ${i}`, createdAt: moment })),
    });
    const ids = await everyPage(w.travelerA, '/notifications');
    expect(ids).toEqual([...new Set(ids)].sort().reverse());
    expect(ids).toHaveLength(COUNT);
  });
});
