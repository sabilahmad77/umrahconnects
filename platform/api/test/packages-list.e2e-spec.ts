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
});
