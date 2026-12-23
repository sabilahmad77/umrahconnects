import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { bearer, buildWorld, World } from './fixtures';

describe('GET /packages', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());

  it('returns every package of the organization, not only the newest 20', async () => {
    const first = await ctx.http().post(api('/packages')).set(bearer(w.opA)).send({ name: 'Oldest package', type: 'UMRAH', priceAdult: 100 });
    expect(first.status).toBe(201);
    for (let i = 0; i < 21; i += 1) {
      await ctx.http().post(api('/packages')).set(bearer(w.opA)).send({ name: `Package ${i}`, type: 'UMRAH', priceAdult: 100 });
    }
    const list = await ctx.http().get(api('/packages')).set(bearer(w.opA));
    expect(list.body.data.items.map((p: any) => p.id)).toContain(first.body.data.id);
    expect(list.body.data.total).toBe(list.body.data.items.length);
  });

  it('honors page and limit, with no package missing or repeated', async () => {
    const page = (query: string) => ctx.http().get(api(`/packages${query}`)).set(bearer(w.opA));
    const all = (await page('')).body.data;
    const first = (await page('?page=1&limit=20')).body.data;
    const second = (await page('?page=2&limit=20')).body.data;
    expect(first).toMatchObject({ total: all.total, page: 1, limit: 20, totalPages: 2 });
    expect(first.items).toHaveLength(20);
    expect([...first.items, ...second.items].map((p: any) => p.id)).toEqual(all.items.map((p: any) => p.id));
    expect((await page('?page=3&limit=20')).body.data.items).toEqual([]);
    expect((await page('?limit=0')).status).toBe(400);
    expect((await page('?limit=101')).status).toBe(400);
  });
});
