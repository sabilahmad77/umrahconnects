import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { bodyFingerprint, STALE_CLAIM_MS, STALE_REFUND_CLAIM_MS } from '../src/common/idempotency/idempotency.interceptor';

/**
 * N-FORM-1 / A12-1 — duplicate submission is prevented by the SERVER.
 *
 * The browser's single-flight only joins identical writes inside ONE tab: A12
 * fired five identical `POST /pilgrims` and got five pilgrims, and reproduced it
 * with two real browser tabs signed in as the same operator. A create that
 * carries an `Idempotency-Key` is now settled once: the first request creates the
 * record and its response is replayed to every duplicate.
 */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('N-FORM-1: identical creates happen once', () => {
  let ctx: TestContext;
  let w: World;

  const post = (a: Actor, path: string, body: Record<string, unknown>, key?: string) => {
    const req = ctx.http().post(api(path)).set(bearer(a));
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const ok = async (a: Actor, path: string, body: Record<string, unknown>, key?: string) => {
    const res = await post(a, path, body, key);
    if (res.status >= 300) throw new Error(`${a.email} POST ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  };
  /** Five identical submissions of the same form, at the same moment. */
  const fiveTimes = (a: Actor, path: string, body: Record<string, unknown>, key: string) =>
    Promise.all(Array.from({ length: 5 }, () => post(a, path, body, key)));

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('five identical POST /pilgrims create ONE pilgrim (A12-1 reproduced, then closed)', async () => {
    const passportNumber = `IDEM${uniq()}`;
    const body = { firstName: 'Duplicate', lastName: 'Submission', passportNumber, nationality: 'SA' };
    const responses = await fiveTimes(w.opA, '/pilgrims', body, randomUUID());

    expect(responses.map((r) => r.status)).toEqual(Array(5).fill(201));
    const ids = responses.map((r) => r.body.data.id);
    expect(new Set(ids).size, 'every duplicate answered with the same record').toBe(1);
    // Exactly one duplicate did the work; the rest replayed its answer.
    expect(responses.filter((r) => r.headers['idempotent-replay'] === 'false')).toHaveLength(1);
    expect(await ctx.prisma.pilgrim.count({ where: { tenantId: w.tenants.opA, passportNumber } })).toBe(1);
    // And the answer really is the first one, not a second rendering of it.
    for (const r of responses) expect(r.body).toEqual(responses[0].body);
  });

  it('B1: a repeated partial refund pays out once; a new key is a new refund', async () => {
    const pkg = await ok(w.opA, '/packages', { name: `Refund ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
    const booking = await ok(w.opA, '/bookings', { packageId: pkg.id, paxAdult: 1, depositAmount: 500 });
    const payment = await ctx.prisma.payment.findFirstOrThrow({ where: { bookingId: booking.id } });
    const path = `/finance/payments/${payment.id}/refund`;

    const key = randomUUID();
    const responses = await fiveTimes(w.financeA, path, { amount: 100 }, key);
    expect(responses.map((r) => r.status)).toEqual(Array(5).fill(201));
    const once = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(Number(once.refundedCents)).toBe(10_000);

    expect((await post(w.financeA, path, { amount: 100 }, randomUUID())).status).toBe(201);
    const twice = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(Number(twice.refundedCents)).toBe(20_000);
  });

  it('the same five-at-once submission on three more create routes', async () => {
    // Hotel (an operator's own property record)
    const hotelName = `Idem Hotel ${uniq()}`;
    const hotels = await fiveTimes(w.opA, '/hotels', { name: hotelName, city: 'Makkah', country: 'SA' }, randomUUID());
    expect(hotels.map((r) => r.status)).toEqual(Array(5).fill(201));
    expect(new Set(hotels.map((r) => r.body.data.id)).size).toBe(1);
    expect(await ctx.prisma.hotel.count({ where: { tenantId: w.tenants.opA, name: hotelName } })).toBe(1);

    // Vehicle
    const plateNumber = `IDM-${uniq().slice(0, 6)}`;
    const vehicles = await fiveTimes(w.transportA, '/transport/vehicles', { type: 'BUS', plateNumber, capacity: 40 }, randomUUID());
    expect(vehicles.map((r) => r.status)).toEqual(Array(5).fill(201));
    expect(new Set(vehicles.map((r) => r.body.data.id)).size).toBe(1);
    expect(await ctx.prisma.vehicle.count({ where: { tenantId: w.tenants.transportA, plateNumber } })).toBe(1);

    // Social post (the community feed, where a double click is most visible)
    const content = `Assalamu alaikum from the idempotency test ${uniq()}`;
    const posts = await fiveTimes(w.travelerA, '/social/posts', { content }, randomUUID());
    expect(posts.map((r) => r.status)).toEqual(Array(5).fill(201));
    expect(new Set(posts.map((r) => r.body.data.id)).size).toBe(1);
    expect(await ctx.prisma.post.count({ where: { body: content } })).toBe(1);
  });

  it('a repeat minutes later still replays the first answer; a NEW key creates a second record', async () => {
    const key = randomUUID();
    const body = { firstName: 'Replay', lastName: 'Later', passportNumber: `IDEM${uniq()}`, nationality: 'SA' };
    const first = await ok(w.opA, '/pilgrims', body, key);
    const again = await post(w.opA, '/pilgrims', body, key);
    expect([again.status, again.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(again.body.data.id).toBe(first.id);

    // A deliberate second submission is a new attempt, and still creates a record.
    const deliberate = await ok(w.opA, '/pilgrims', { ...body, passportNumber: `IDEM${uniq()}` }, randomUUID());
    expect(deliberate.id).not.toBe(first.id);
    expect(await ctx.prisma.pilgrim.count({ where: { tenantId: w.tenants.opA, lastNameEn: 'Later' } })).toBe(2);
  });

  it('an edit whose answer was lost gets that answer on the repeat, and is applied once', async () => {
    const pilgrim = await ok(w.opA, '/pilgrims', { firstName: 'Edit', lastName: 'Repeat', passportNumber: `IDEM${uniq()}`, nationality: 'SA' });
    const opened = await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id: pilgrim.id } });
    const edit = (key?: string) => {
      const req = ctx.http().put(api(`/pilgrims/${pilgrim.id}`)).set(bearer(w.opA));
      if (key) req.set('Idempotency-Key', key);
      return req.send({ firstName: 'Edited', rowVersion: opened.rowVersion });
    };
    const key = randomUUID();
    const first = await edit(key);
    const repeat = await edit(key);
    expect([first.status, repeat.status]).toEqual([200, 200]);
    expect(repeat.body).toEqual(first.body);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    // Somebody else holding the old version is still told that the record changed.
    const other = await edit(randomUUID());
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('CHANGED_MEANWHILE');
  });

  it('the same key with a different body is refused (409), and changes nothing', async () => {
    const key = randomUUID();
    const first = await ok(w.opA, '/pilgrims', { firstName: 'Key', lastName: 'Owner', passportNumber: `IDEM${uniq()}`, nationality: 'SA' }, key);
    const conflict = await post(w.opA, '/pilgrims', { firstName: 'Key', lastName: 'Thief', passportNumber: `IDEM${uniq()}`, nationality: 'SA' }, key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await ctx.prisma.pilgrim.count({ where: { tenantId: w.tenants.opA, lastNameEn: 'Thief' } })).toBe(0);
    expect(await ctx.prisma.pilgrim.findUnique({ where: { id: first.id } })).toBeTruthy();
  });

  it('a key belongs to one user: another operator of the same organization is unaffected', async () => {
    const key = randomUUID();
    const body = { firstName: 'Shared', lastName: 'Key', passportNumber: `IDEM${uniq()}`, nationality: 'SA' };
    const mine = await ok(w.opA, '/pilgrims', body, key);
    const theirs = await ok(w.staffA, '/pilgrims', { ...body, passportNumber: `IDEM${uniq()}` }, key);
    expect(theirs.id).not.toBe(mine.id);
    const rows = await ctx.prisma.idempotencyKey.findMany({ where: { key }, select: { userId: true } });
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set([w.opA.id, w.staffA.id]));
  });

  it('a failed create releases the key: the corrected request goes through', async () => {
    const key = randomUUID();
    const refused = await post(w.opA, '/pilgrims', { firstName: 'Bad', lastName: 'Body', notAField: true }, key);
    expect(refused.status).toBe(400);
    expect(await ctx.prisma.idempotencyKey.count({ where: { key } })).toBe(0);
    const fixed = await ok(w.opA, '/pilgrims', { firstName: 'Corrected', lastName: 'Retry', passportNumber: `IDEM${uniq()}`, nationality: 'SA' }, key);
    expect(fixed.id).toBeTruthy();
  });

  it('a replay is not written to the audit trail as a second create', async () => {
    const trail = () => ctx.prisma.auditLog.count({ where: { resource: 'pilgrims', action: 'CREATE', actorId: w.opA.id } });
    const key = randomUUID();
    const body = { firstName: 'Audited', lastName: 'Once', passportNumber: `IDEM${uniq()}`, nationality: 'SA' };
    const before = await trail();
    const created = await ok(w.opA, '/pilgrims', body, key);
    await post(w.opA, '/pilgrims', body, key);
    await post(w.opA, '/pilgrims', body, key);
    // The audit interceptor writes after the response; give it a moment to land.
    await new Promise((r) => setTimeout(r, 400));
    // One create, one audit entry — the two replays created nothing and say nothing.
    expect(await trail()).toBe(before + 1);
    expect(created.id).toBeTruthy();
  });

  it('money keeps its own idempotency: a payment intent is not routed through this table', async () => {
    const before = await ctx.prisma.idempotencyKey.count();
    const key = randomUUID();
    const res = await post(w.travelerA, '/payments/intents', { invoiceId: randomUUID(), amountCents: 100 }, key);
    // Whatever the route answers (the invoice does not exist), the header was ignored.
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await ctx.prisma.idempotencyKey.count()).toBe(before);
  });

  it('requests without the header behave exactly as before (five records, as the API always allowed)', async () => {
    const lastName = `NoKey${uniq()}`;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        post(w.opA, '/pilgrims', { firstName: 'No', lastName, passportNumber: `IDEM${uniq()}`, nationality: 'SA' }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(5).fill(201));
    expect(await ctx.prisma.pilgrim.count({ where: { tenantId: w.tenants.opA, lastNameEn: lastName } })).toBe(5);
  });

  describe('R12: a claim whose request died does not block its key for 24 hours', () => {
    /** What a request leaves behind when it dies after claiming (or cannot store its answer). */
    const abandonedClaim = (a: Actor, path: string, body: Record<string, unknown>, key: string, ageMs = STALE_CLAIM_MS + 60_000) =>
      ctx.prisma.idempotencyKey.create({
        data: {
          userId: a.id, key, method: 'POST', path, requestHash: bodyFingerprint(body),
          createdAt: new Date(Date.now() - ageMs), expiresAt: new Date(Date.now() + 23 * 60 * 60_000),
        },
      });
    const refundable = async () => {
      const pkg = await ok(w.opA, '/packages', { name: `Stale ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
      const booking = await ok(w.opA, '/bookings', { packageId: pkg.id, paxAdult: 1, depositAmount: 500 });
      return ctx.prisma.payment.findFirstOrThrow({ where: { bookingId: booking.id } });
    };

    it('a retry takes over a stale claim and creates the record once', async () => {
      const passportNumber = `STALE${uniq()}`;
      const body = { firstName: 'Stale', lastName: 'Claim', passportNumber, nationality: 'SA' };
      const key = randomUUID();
      await abandonedClaim(w.opA, '/pilgrims', body, key);

      const retries = await fiveTimes(w.opA, '/pilgrims', body, key);
      expect(retries.map((r) => r.status)).toEqual(Array(5).fill(201));
      expect(new Set(retries.map((r) => r.body.data.id)).size).toBe(1);
      expect(retries.filter((r) => r.headers['idempotent-replay'] === 'false')).toHaveLength(1);
      expect(await ctx.prisma.pilgrim.count({ where: { tenantId: w.tenants.opA, passportNumber } })).toBe(1);
    });

    it('the same key with a different body is still refused, stale or not', async () => {
      const key = randomUUID();
      await abandonedClaim(w.opA, '/pilgrims', { firstName: 'One' }, key);
      const res = await post(w.opA, '/pilgrims', { firstName: 'Two', lastName: 'X', passportNumber: `S${uniq()}`, nationality: 'SA' }, key);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('a stale refund claim is taken over when the payment has not been refunded since', async () => {
      const payment = await refundable();
      const path = `/finance/payments/${payment.id}/refund`;
      const key = randomUUID();
      await abandonedClaim(w.financeA, path, { amount: 100 }, key, STALE_REFUND_CLAIM_MS + 60_000);
      expect((await post(w.financeA, path, { amount: 100 }, key)).status).toBe(201);
      const after = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(Number(after.refundedCents)).toBe(10_000);
    });

    it('a stale refund claim is NOT taken over once the payment was refunded after it: the caller must reload', async () => {
      const payment = await refundable();
      const path = `/finance/payments/${payment.id}/refund`;
      const key = randomUUID();
      // The first attempt claimed the key, refunded, then lost its answer.
      await abandonedClaim(w.financeA, path, { amount: 100 }, key, STALE_REFUND_CLAIM_MS + 60_000);
      expect((await post(w.financeA, path, { amount: 100 }, randomUUID())).status).toBe(201);

      const retry = await post(w.financeA, path, { amount: 100 }, key);
      expect(retry.status).toBe(409);
      expect(retry.body.error.code).toBe('REFUND_BALANCE_CHANGED');
      const after = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(Number(after.refundedCents)).toBe(10_000);
    });

    it.each(['PENDING', 'SENT'])('a stale refund claim is NOT taken over while a refund sent after it is %s', async (status) => {
      const payment = await refundable();
      const path = `/finance/payments/${payment.id}/refund`;
      const key = randomUUID();
      await abandonedClaim(w.financeA, path, { amount: 100 }, key, STALE_REFUND_CLAIM_MS + 60_000);
      await ctx.prisma.paymentTransaction.create({
        data: { tenantId: payment.tenantId, paymentId: payment.id, provider: 'stripe', type: 'REFUND_ATTEMPT', amountCents: 10_000, status },
      });
      const retry = await post(w.financeA, path, { amount: 100 }, key);
      expect(retry.status).toBe(409);
      expect(retry.body.error.code).toBe('REFUND_BALANCE_CHANGED');
      expect(Number((await ctx.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).refundedCents)).toBe(0);
    });
  });
});
