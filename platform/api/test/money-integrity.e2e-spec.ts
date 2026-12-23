import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Stripe events are verified offline with a test signing secret; nothing here reaches Stripe.
vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_offline_only_never_called';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_offline_money_integrity';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_offline_money_integrity';
});

import { createHmac } from 'crypto';
import Stripe from 'stripe';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { bodyFingerprint, STALE_REFUND_CLAIM_MS } from '../src/common/idempotency/idempotency.interceptor';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { SandboxProvider } from '../src/modules/payments/providers/sandbox.provider';

/**
 * Money-integrity regressions for the open items of CLAUDE_PRODUCTION_HANDOFF.md section 5
 * (coordinator checklist B6–B14) and of the independent review (R2–R5). Every test here
 * failed on 1038cbb.
 */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const STRIPE_SECRET = 'whsec_offline_money_integrity';
const SANDBOX_SECRET = 'test-sandbox-webhook-secret';
type Method = 'get' | 'post' | 'put' | 'delete';

describe('money integrity (B6–B14, R2–R5)', () => {
  let ctx: TestContext;
  let w: World;

  const call = (
    a: Actor,
    method: Method,
    path: string,
    body?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) => {
    const req = ctx.http()[method](api(path)).set(bearer(a)).set(headers);
    return body !== undefined ? req.send(body) : req;
  };
  const ok = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>, headers?: Record<string, string>) => {
    const res = await call(a, method, path, body, headers);
    if (res.status >= 300) throw new Error(`${a.email} ${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body?.data ?? res.body;
  };
  const key = () => ({ 'Idempotency-Key': `money-${uniq()}` });
  const paymentRow = (id: string) => ctx.prisma.payment.findUniqueOrThrow({ where: { id } });
  const invoiceRow = (id: string) => ctx.prisma.invoice.findUniqueOrThrow({ where: { id } });
  const ledger = (paymentId: string) =>
    ctx.prisma.paymentTransaction.findMany({ where: { paymentId }, orderBy: { createdAt: 'asc' } });

  /** Waits until at least `n` database sessions are blocked on a lock. */
  const lockWaiters = async (n: number) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const [row] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*)::bigint AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (Number(row.n) >= n) return;
      if (Date.now() > deadline) throw new Error(`expected ${n} sessions waiting on a lock, saw ${row.n}`);
      await sleep(25);
    }
  };
  /** Holds a row lock (taken by `lock`) on the owner connection until `release()`. */
  const holdLock = async (lock: (tx: any) => Promise<unknown>) => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const isTaken = new Promise<void>((resolve) => (taken = resolve));
    const done = ctx.prisma.$transaction(
      async (tx) => {
        await lock(tx);
        taken();
        await released;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    await isTaken;
    return async () => {
      release();
      await done;
    };
  };

  const pkg = async (price: number) =>
    ok(w.opA, 'post', '/packages', { name: `Money ${uniq()}`, type: 'UMRAH', priceAdult: price });
  const booking = async (price: number, deposit?: number) =>
    ok(w.opA, 'post', '/bookings', {
      packageId: (await pkg(price)).id,
      departureDate: day(30),
      returnDate: day(40),
      paxAdult: 1,
      ...(deposit ? { depositAmount: deposit } : {}),
    });
  /** An issued invoice of opA with a captured sandbox card payment of `amount` (major units). */
  const paidByCard = async (total: number, amount: number) => {
    const inv = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: `Card ${uniq()}`, subtotal: total });
    await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
    const card = await ok(w.opA, 'post', '/payments/intents', { invoiceId: inv.id, amount });
    await ok(w.opA, 'post', `/payments/intents/${card.id}/confirm`, {});
    return { inv, card: await paymentRow(card.id) };
  };
  /** An issued invoice of opA with a manual (bank transfer) payment of `amount`. */
  const paidByHand = async (total: number, amount: number) => {
    const inv = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: `Bank ${uniq()}`, subtotal: total });
    await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
    const pay = await ok(w.financeA, 'post', `/finance/invoices/${inv.id}/payments`, { amount, method: 'bank_transfer' });
    return { inv, pay };
  };
  const sandboxEvent = (type: string, data: Record<string, unknown>) => {
    const raw = JSON.stringify({ id: `evt_${uniq()}`, type, data });
    const sig = `sha256=${createHmac('sha256', SANDBOX_SECRET).update(raw).digest('hex')}`;
    return ctx.http().post(api('/payments/webhook/sandbox')).set('Content-Type', 'application/json').set('x-signature', sig).send(raw);
  };
  const stripeEvent = (type: string, object: Record<string, unknown>, created = Math.floor(Date.now() / 1000)) => {
    const payload = JSON.stringify({
      id: `evt_${uniq()}`,
      object: 'event',
      type,
      livemode: false,
      created,
      api_version: '2024-06-20',
      data: { object },
    });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: STRIPE_SECRET });
    return ctx.http().post(api('/payments/webhook/stripe')).set('Content-Type', 'application/json').set('stripe-signature', header).send(payload);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    // The invoice-number counter row of opA exists from here on (B6 locks it).
    await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Counter', subtotal: 1 });
  });
  afterAll(async () => ctx?.close());

  describe('B6: generateInvoice race', () => {
    it('simultaneous generate-invoice calls make one live invoice, and the database refuses a second', async () => {
      const b = await booking(1000, 200);
      // Every caller passes its first look for an invoice, then waits on the invoice number.
      const release = await holdLock((tx) =>
        tx.$executeRaw`SELECT 1 FROM core.reference_counters WHERE tenant_id = ${w.tenants.opA}::uuid AND prefix = 'INV' FOR UPDATE`,
      );
      const racers = [1, 2, 3].map(() => call(w.opA, 'post', `/bookings/${b.id}/generate-invoice`).then((r) => r));
      await lockWaiters(3);
      await release();
      const results = await Promise.all(racers);
      expect(results.map((r) => r.status)).toEqual([201, 201, 201]);

      const live = await ctx.prisma.invoice.findMany({
        where: { bookingId: b.id, status: { notIn: ['VOID', 'CANCELLED'] } },
      });
      expect(live).toHaveLength(1);
      expect(new Set(results.map((r) => r.body.data.id))).toEqual(new Set([live[0].id]));
      // The deposit is on that invoice once.
      expect(Number(live[0].paidCents)).toBe(20_000);
      const deposit = await ctx.prisma.payment.findMany({ where: { bookingId: b.id } });
      expect(deposit.map((p) => [p.gateway, p.invoiceId])).toEqual([['booking_deposit', live[0].id]]);

      // Defence in depth: a second live customer invoice for the booking cannot be stored at all.
      await expect(
        ctx.prisma.invoice.create({
          data: {
            tenantId: w.tenants.opA,
            invoiceRef: `INV-DUP-${uniq()}`,
            bookingId: b.id,
            type: 'CUSTOMER',
            status: 'ISSUED',
            issuedToName: 'Duplicate',
            subtotalCents: BigInt(1),
            totalCents: BigInt(1),
          },
        }),
      ).rejects.toThrow(/Unique constraint/);
      // Supplier invoices for the same booking are not limited.
      await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Hotel', subtotal: 10, bookingId: b.id, type: 'VENDOR' });
    });
  });

  describe('B7: live-invoice lookup and per-currency backing', () => {
    it('a supplier invoice on the booking is not taken for its customer invoice', async () => {
      const b = await booking(800);
      const vendor = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Transport supplier', subtotal: 300, bookingId: b.id, type: 'VENDOR' });
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      expect(inv.id).not.toBe(vendor.id);
      expect([inv.type, inv.totalCents]).toEqual(['CUSTOMER', 80_000]);
    });

    it('money in another currency is neither moved onto the invoice nor counted as backing it', async () => {
      const b = await booking(2000, 500);
      const usd = await ctx.prisma.payment.create({
        data: {
          tenantId: w.tenants.opA,
          bookingId: b.id,
          amountCents: BigInt(30_000),
          currency: 'USD',
          gateway: 'bank_transfer',
          status: 'COMPLETED',
          paidAt: new Date(),
          idempotencyKey: `usd-${uniq()}`,
        },
      });
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      expect([inv.currency, inv.paidCents]).toEqual(['SAR', 50_000]);
      expect((await paymentRow(usd.id)).invoiceId).toBeNull();
      const onInvoice = await ctx.prisma.payment.findMany({ where: { invoiceId: inv.id } });
      expect(onInvoice.map((p) => [p.gateway, p.currency, Number(p.amountCents)])).toEqual([['booking_deposit', 'SAR', 50_000]]);
    });
  });

  describe('B8: a refund needs a key or the refunded total it was made against', () => {
    it('a provider refund with neither is refused before anything moves', async () => {
      const { card } = await paidByCard(500, 500);
      const bare = await call(w.financeA, 'post', `/payments/${card.id}/refund`, { amount: 10 });
      expect([bare.status, bare.body.error?.code]).toEqual([400, 'REFUND_PROTECTION_REQUIRED']);
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(0);
      await ok(w.financeA, 'post', `/payments/${card.id}/refund`, { amount: 10 }, key());
      await ok(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=1000`, { amount: 10 });
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(2_000);
    });

    it('a manual refund with neither is refused the same way', async () => {
      const { pay } = await paidByHand(500, 500);
      const bare = await call(w.financeA, 'post', `/finance/payments/${pay.id}/refund`, { amount: 10, reason: 'test' });
      expect([bare.status, bare.body.error?.code]).toEqual([400, 'REFUND_PROTECTION_REQUIRED']);
      expect(Number((await paymentRow(pay.id)).refundedCents)).toBe(0);
      await ok(w.financeA, 'post', `/finance/payments/${pay.id}/refund?expectedRefundedCents=0`, { amount: 10, reason: 'test' });
      expect(Number((await paymentRow(pay.id)).refundedCents)).toBe(1_000);
    });
  });

  describe('B9: manual refund reason and post-commit failures', () => {
    it('the reason given for a manual refund is kept with the refund', async () => {
      const { pay } = await paidByHand(400, 400);
      await ok(w.financeA, 'post', `/finance/payments/${pay.id}/refund`, { amount: 25, reason: 'Room not provided' }, key());
      const rows = await ledger(pay.id);
      const refund = rows.find((t) => t.type === 'REFUNDED');
      expect([refund?.message, Number(refund?.amountCents), refund?.actorId]).toEqual(['Room not provided', 2_500, w.financeA.id]);
      const audit = await ctx.prisma.auditLog.findFirst({
        where: { resource: 'payment', resourceId: pay.id, actorId: w.financeA.id },
        orderBy: { occurredAt: 'desc' },
      });
      expect((audit?.metadata as any)?.reason).toBe('Room not provided');
    });

    it('a failure after the refund committed keeps the key, so a retry replays instead of refunding again', async () => {
      const { pay } = await paidByHand(400, 400);
      const notifications = ctx.app.get(NotificationsService);
      const spy = vi.spyOn(notifications, 'fire').mockImplementationOnce(() => {
        throw new Error('connection lost after commit');
      });
      const headers = key();
      const path = `/finance/payments/${pay.id}/refund`;
      const first = await call(w.financeA, 'post', path, { amount: 10, reason: 'overcharge' }, headers);
      spy.mockRestore();
      const retry = await call(w.financeA, 'post', path, { amount: 10, reason: 'overcharge' }, headers);
      expect(Number((await paymentRow(pay.id)).refundedCents)).toBe(1_000);
      expect([first.status, retry.status, retry.headers['idempotent-replay']]).toEqual([201, 201, 'true']);
    });
  });

  describe('B10: refund() and a concurrent payment event on the same invoice', () => {
    it('the invoice paid total counts both the capture and the refund', async () => {
      const b = await booking(1000);
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
      const y = await ok(w.opA, 'post', '/payments/intents', { invoiceId: inv.id, amount: 400 });
      await ok(w.opA, 'post', `/payments/intents/${y.id}/confirm`, {});
      const x = await ok(w.opA, 'post', '/payments/intents', { invoiceId: inv.id, amount: 300 });

      // The capture of X stops after writing the invoice, on the booking row.
      const release = await holdLock((tx) => tx.$executeRaw`SELECT 1 FROM plugin_booking.bookings WHERE id = ${b.id}::uuid FOR UPDATE`);
      const capture = call(w.opA, 'post', `/payments/intents/${x.id}/confirm`, {}).then((r) => r);
      await lockWaiters(1);
      const refund = call(w.financeA, 'post', `/payments/${y.id}/refund?expectedRefundedCents=0`, { amount: 100 }).then((r) => r);
      await lockWaiters(2);
      await release();
      expect([(await capture).status, (await refund).status]).toEqual([201, 201]);

      const row = await invoiceRow(inv.id);
      expect([row.status, Number(row.paidCents)]).toEqual(['PARTIALLY_PAID', 60_000]);
      const bk = await ctx.prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
      expect(Number(bk.paidAmountCents)).toBe(60_000);
    });
  });

  describe('B11: booking money and invoices made outside generate-invoice', () => {
    it('POST /finance/invoices with a bookingId takes the deposit, and a second live one is refused', async () => {
      const b = await booking(2000, 500);
      const inv = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Manual', subtotal: 2000, bookingId: b.id });
      expect(inv.paidCents).toBe(50_000);
      const deposit = await ctx.prisma.payment.findFirstOrThrow({ where: { bookingId: b.id, gateway: 'booking_deposit' } });
      expect(deposit.invoiceId).toBe(inv.id);
      expect((await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`)).id).toBe(inv.id);
      const second = await call(w.opA, 'post', '/finance/invoices', { issuedToName: 'Again', subtotal: 2000, bookingId: b.id });
      expect([second.status, second.body.error?.code]).toEqual([409, 'BOOKING_HAS_LIVE_INVOICE']);
    });

    it('a booking payment captured after generate-invoice goes onto the invoice', async () => {
      const b = await booking(1000);
      const intent = await ok(w.opA, 'post', '/payments/intents', { bookingId: b.id, amount: 250 });
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      expect(inv.paidCents).toBe(0);
      await ok(w.opA, 'post', `/payments/intents/${intent.id}/confirm`, {});

      expect((await paymentRow(intent.id)).invoiceId).toBe(inv.id);
      expect(Number((await invoiceRow(inv.id)).paidCents)).toBe(25_000);
      expect(Number((await ctx.prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).paidAmountCents)).toBe(25_000);
      expect((await ledger(intent.id)).map((t) => t.type)).toContain('MOVED_TO_INVOICE');
    });
  });

  describe('B12: a provider refund that fails later is reversed', () => {
    it('sandbox: the refund-failed event gives the money back to the payment, invoice and booking', async () => {
      const b = await booking(1000);
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
      const intent = await ok(w.opA, 'post', '/payments/intents', { invoiceId: inv.id, amount: 500 });
      await ok(w.opA, 'post', `/payments/intents/${intent.id}/confirm`, {});
      await ok(w.financeA, 'post', `/payments/${intent.id}/refund?expectedRefundedCents=0`, { amount: 200, reason: 'goodwill' });
      const refunded = (await ledger(intent.id)).find((t) => t.type === 'REFUNDED')!;
      expect(Number((await invoiceRow(inv.id)).paidCents)).toBe(30_000);

      const card = await paymentRow(intent.id);
      const failed = await sandboxEvent('payment.refund_failed', {
        providerRef: card.gatewayRef,
        refundRef: refunded.providerRef,
        amountCents: 20_000,
        failureReason: 'expired_or_canceled_card',
      });
      expect([failed.status, failed.body.data?.result]).toEqual([200, 'refund reversed']);
      const after = await paymentRow(intent.id);
      expect([after.status, Number(after.refundedCents)]).toEqual(['COMPLETED', 0]);
      expect(Number((await invoiceRow(inv.id)).paidCents)).toBe(50_000);
      expect(Number((await ctx.prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).paidAmountCents)).toBe(50_000);
      expect((await ledger(intent.id)).filter((t) => t.type === 'REFUND_FAILED')).toHaveLength(1);

      // The same failure reported again changes nothing.
      const again = await sandboxEvent('payment.refund_failed', { providerRef: card.gatewayRef, refundRef: refunded.providerRef, amountCents: 20_000 });
      expect(again.body.data?.result).toBe('ignored: already reversed');
      expect(Number((await paymentRow(intent.id)).refundedCents)).toBe(0);
      // And the refund can be made again.
      await ok(w.financeA, 'post', `/payments/${intent.id}/refund?expectedRefundedCents=0`, { amount: 200, reason: 'second try' });
      expect(Number((await paymentRow(intent.id)).refundedCents)).toBe(20_000);
    });

    it('stripe: refund.failed and charge.refund.updated reverse the recorded refund; a stale charge.refunded does not restore it', async () => {
      const inv = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: `Stripe ${uniq()}`, subtotal: 400 });
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
      const pi = `pi_${uniq()}`;
      const p = await ctx.prisma.payment.create({
        data: {
          tenantId: w.tenants.opA,
          invoiceId: inv.id,
          amountCents: BigInt(40_000),
          currency: 'SAR',
          gateway: 'stripe',
          gatewayRef: pi,
          idempotencyKey: `stripe-${uniq()}`,
          status: 'PARTIALLY_REFUNDED',
          paidAt: new Date(),
          refundedCents: BigInt(25_000),
          refundedAt: new Date(),
        },
      });
      // Two refunds were recorded when Stripe answered "pending".
      for (const [ref, amount] of [['re_a', 15_000], ['re_b', 10_000]] as const) {
        await ctx.prisma.paymentTransaction.create({
          data: { tenantId: w.tenants.opA, paymentId: p.id, provider: 'stripe', type: 'REFUNDED', amountCents: BigInt(amount), currency: 'SAR', providerRef: `${ref}_${p.id}`, status: 'PARTIALLY_REFUNDED' },
        });
      }
      await ctx.prisma.invoice.update({ where: { id: inv.id }, data: { paidCents: BigInt(15_000), status: 'PARTIALLY_PAID' } });
      const earlier = Math.floor(Date.now() / 1000) - 60;

      const a = await stripeEvent('refund.failed', {
        id: `re_a_${p.id}`, object: 'refund', amount: 15_000, currency: 'sar', payment_intent: pi, status: 'failed', failure_reason: 'expired_or_canceled_card',
      });
      expect(a.body.data?.result).toBe('refund reversed');
      expect(Number((await paymentRow(p.id)).refundedCents)).toBe(10_000);

      const bLegacy = await stripeEvent('charge.refund.updated', {
        id: `re_b_${p.id}`, object: 'refund', amount: 10_000, currency: 'sar', payment_intent: pi, status: 'failed', failure_reason: 'lost_or_stolen_card',
      });
      expect(bLegacy.body.data?.result).toBe('refund reversed');
      const after = await paymentRow(p.id);
      expect([after.status, Number(after.refundedCents)]).toEqual(['COMPLETED', 0]);
      expect([(await invoiceRow(inv.id)).status, Number((await invoiceRow(inv.id)).paidCents)]).toEqual(['PAID', 40_000]);

      // A charge.refunded sent before the failures arrives late: it must not bring the refund back.
      const stale = await stripeEvent(
        'charge.refunded',
        { id: `ch_${uniq()}`, object: 'charge', payment_intent: pi, amount: 40_000, amount_refunded: 25_000, amount_captured: 40_000, captured: true, currency: 'sar' },
        earlier,
      );
      expect(stale.body.data?.result).toMatch(/^ignored/);
      expect(Number((await paymentRow(p.id)).refundedCents)).toBe(0);
      // A refund that succeeded is left alone.
      const fine = await stripeEvent('refund.updated', {
        id: `re_c_${p.id}`, object: 'refund', amount: 1_000, currency: 'sar', payment_intent: pi, status: 'succeeded',
      });
      expect(fine.body.data?.result).toBe('ignored');
    });
  });

  describe('R2: generate-invoice and a concurrent refund', () => {
    it('a refund that commits while the invoice is being made does not come back as a deposit', async () => {
      const b = await booking(1000);
      const card = await ok(w.opA, 'post', '/payments/intents', { bookingId: b.id, amount: 200 });
      await ok(w.opA, 'post', `/payments/intents/${card.id}/confirm`, {});
      // Generate-invoice has read the booking (paid 200) and waits on the invoice number.
      const release = await holdLock((tx) =>
        tx.$executeRaw`SELECT 1 FROM core.reference_counters WHERE tenant_id = ${w.tenants.opA}::uuid AND prefix = 'INV' FOR UPDATE`,
      );
      const generating = call(w.opA, 'post', `/bookings/${b.id}/generate-invoice`).then((r) => r);
      await lockWaiters(1);
      await ok(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 50, reason: 'partial' });
      await release();
      const res = await generating;
      expect(res.status).toBe(201);

      const deposits = await ctx.prisma.payment.count({ where: { bookingId: b.id, gateway: 'booking_deposit' } });
      expect([deposits, Number(res.body.data.paidCents)]).toEqual([0, 15_000]);
    });
  });

  describe('R3: a refund and an invoice move on the same payment', () => {
    it('a manual refund adjusts the invoice the payment is on, not the one it left', async () => {
      const b = await booking(1000);
      const first = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      await ok(w.opA, 'put', `/finance/invoices/${first.id}/issue`);
      const pay = await ok(w.financeA, 'post', `/finance/invoices/${first.id}/payments`, { amount: 500, method: 'bank_transfer' });
      const second = await ctx.prisma.invoice.create({
        data: {
          tenantId: w.tenants.opA,
          invoiceRef: `INV-R3-${uniq()}`,
          bookingId: b.id,
          type: 'VENDOR',
          issuedToName: 'Move target',
          subtotalCents: BigInt(100_000),
          totalCents: BigInt(100_000),
          currency: 'SAR',
        },
      });
      // A mover holds the booking's money lock, has read the payment (500 net) and moves it.
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let moving!: () => void;
      const isMoving = new Promise<void>((resolve) => (moving = resolve));
      const mover = ctx.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pay:booking:${b.id}`}, 0))`;
          const [{ net }] = await tx.$queryRaw<{ net: bigint }[]>`
            SELECT amount_cents - refunded_cents AS net FROM plugin_finance.payments WHERE id = ${pay.id}::uuid`;
          moving();
          await released;
          await tx.$executeRaw`UPDATE plugin_finance.payments SET invoice_id = ${second.id}::uuid WHERE id = ${pay.id}::uuid`;
          await tx.$executeRaw`UPDATE plugin_finance.invoices SET paid_cents = 0 WHERE id = ${first.id}::uuid`;
          await tx.$executeRaw`UPDATE plugin_finance.invoices SET paid_cents = ${net} WHERE id = ${second.id}::uuid`;
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
      await isMoving;
      const refund = call(w.financeA, 'post', `/finance/payments/${pay.id}/refund?expectedRefundedCents=0`, { amount: 100, reason: 'R3' }).then((r) => r);
      // The refund must wait for the mover; let the mover finish either way.
      await Promise.race([lockWaiters(1), refund]).catch(() => undefined);
      release();
      await mover;
      expect((await refund).status).toBe(201);

      expect(Number((await invoiceRow(second.id)).paidCents)).toBe(40_000);
      expect(Number((await invoiceRow(first.id)).paidCents)).toBe(0);
      expect(Number((await paymentRow(pay.id)).refundedCents)).toBe(10_000);
    });
  });

  describe('R4: a refund whose answer is lost never becomes a second refund', () => {
    const real = SandboxProvider.prototype.refund;

    it('the provider made the refund but its answer was lost: the refund is recorded once and not sent again', async () => {
      const { card } = await paidByCard(1000, 300);
      let reached = 0;
      const spy = vi.spyOn(SandboxProvider.prototype, 'refund').mockImplementation(async function (this: SandboxProvider, ...args) {
        reached += 1;
        const res = await real.apply(this, args);
        if (reached === 1) throw new Error('socket hang up');
        return res;
      });
      try {
        const first = await call(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 100, reason: 'lost answer' }, key());
        const retry = await call(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 100, reason: 'lost answer' }, key());
        expect(first.status === 201 || retry.status === 201).toBe(true);
      } finally {
        spy.mockRestore();
      }
      expect(reached).toBe(1);
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(10_000);
      expect((await ledger(card.id)).filter((t) => t.type === 'REFUNDED')).toHaveLength(1);
    });

    it('the refund was made but recording it failed: a retry settles it from the provider instead of refunding again', async () => {
      const { card } = await paidByCard(1000, 300);
      let reached = 0;
      const count = vi.spyOn(SandboxProvider.prototype, 'refund').mockImplementation(async function (this: SandboxProvider, ...args) {
        reached += 1;
        return real.apply(this, args);
      });
      // The database fails right after the provider answered.
      const lost = vi
        .spyOn(PaymentsService.prototype as any, 'recordRefundAttempt')
        .mockImplementationOnce(async () => {
          throw new Error('connection terminated');
        });
      try {
        const first = await call(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 100 }, key());
        expect(first.status).toBeGreaterThanOrEqual(500);
        // A retry made against the old total finds the refund already recorded.
        const retry = await call(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 100 }, key());
        expect([retry.status, retry.body.error?.code]).toEqual([409, 'REFUND_BALANCE_CHANGED']);
      } finally {
        lost.mockRestore();
        count.mockRestore();
      }
      expect(reached).toBe(1);
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(10_000);
      const rows = await ledger(card.id);
      expect(rows.filter((t) => t.type === 'REFUNDED')).toHaveLength(1);
      expect(rows.filter((t) => t.type === 'REFUND_ATTEMPT').map((t) => t.status)).toEqual(['SENT']);
    });
  });

  describe('R5: a refund reference is never sent twice', () => {
    it('after a refund fails and is reversed, the next refund goes to the provider with a new reference', async () => {
      const { card } = await paidByCard(1000, 300);
      const real = SandboxProvider.prototype.refund;
      const sent: (string | undefined)[] = [];
      const spy = vi.spyOn(SandboxProvider.prototype, 'refund').mockImplementation(async function (this: SandboxProvider, ref, amount, reference) {
        sent.push(reference);
        return real.call(this, ref, amount, reference);
      });
      try {
        await ok(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 100 });
        const made = (await ledger(card.id)).find((t) => t.type === 'REFUNDED')!;
        const failed = await sandboxEvent('payment.refund_failed', { providerRef: card.gatewayRef, refundRef: made.providerRef, amountCents: 10_000 });
        expect(failed.body.data?.result).toBe('refund reversed');
        await ok(w.financeA, 'post', `/payments/${card.id}/refund?expectedRefundedCents=0`, { amount: 100 });
      } finally {
        spy.mockRestore();
      }
      expect(sent).toHaveLength(2);
      expect(new Set(sent).size).toBe(2);
      const refunds = (await ledger(card.id)).filter((t) => t.type === 'REFUNDED');
      expect(new Set(refunds.map((t) => t.providerRef)).size).toBe(2);
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(10_000);
    });
  });

  describe('second review: money that must not move, or must move once', () => {
    const bookingPaid = async (id: string) =>
      Number((await ctx.prisma.booking.findUniqueOrThrow({ where: { id } })).paidAmountCents);
    /** A 400 SAR Stripe payment on an issued invoice for a new 1000 SAR booking, counted on both. */
    const stripeOnBooking = async () => {
      const b = await booking(1000);
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
      const pi = `pi_${uniq()}`;
      const p = await ctx.prisma.payment.create({
        data: {
          tenantId: w.tenants.opA,
          invoiceId: inv.id,
          bookingId: b.id,
          amountCents: BigInt(40_000),
          currency: 'SAR',
          gateway: 'stripe',
          gatewayRef: pi,
          idempotencyKey: `stripe-${uniq()}`,
          status: 'COMPLETED',
          paidAt: new Date(),
        },
      });
      await ctx.prisma.invoice.update({ where: { id: inv.id }, data: { paidCents: BigInt(40_000), status: 'PARTIALLY_PAID' } });
      await ctx.prisma.booking.update({ where: { id: b.id }, data: { paidAmountCents: BigInt(40_000) } });
      return { b, inv, p, pi };
    };

    it('a refund retried with the same key after a failed answer is the same refund, not a second partial one', async () => {
      const { card } = await paidByCard(1000, 300);
      const lost = vi.spyOn(PaymentsService.prototype as any, 'recordRefundAttempt').mockImplementationOnce(async () => {
        throw new Error('connection terminated');
      });
      const headers = key();
      const path = `/payments/${card.id}/refund`;
      try {
        // Only the key protects this caller: it sends no expectedRefundedCents.
        const first = await call(w.financeA, 'post', path, { amount: 100 }, headers);
        expect(first.status).toBeGreaterThanOrEqual(500);
        const retry = await call(w.financeA, 'post', path, { amount: 100 }, headers);
        expect([retry.status, retry.body.data?.refundedCents]).toEqual([201, 10_000]);
      } finally {
        lost.mockRestore();
      }
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(10_000);
      expect((await ledger(card.id)).filter((t) => t.type === 'REFUNDED')).toHaveLength(1);
      // Another key is another refund.
      await ok(w.financeA, 'post', path, { amount: 100 }, key());
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(20_000);
    });

    it.each(['PENDING', 'SENT'])('a refund whose request died with its attempt %s is settled by the same key, not refused or repeated', async (status) => {
      const { card } = await paidByCard(1000, 300);
      const headers = key();
      const idempotencyKey = headers['Idempotency-Key'];
      const path = `/payments/${card.id}/refund`;
      const body = { amount: 100 };
      const lost = vi.spyOn(PaymentsService.prototype as any, 'recordRefundAttempt');
      if (status === 'PENDING') {
        lost.mockImplementationOnce(async () => {
          throw new Error('connection terminated');
        });
      }
      try {
        await call(w.financeA, 'post', path, body, headers);
      } finally {
        lost.mockRestore();
      }
      const attempts = () => ctx.prisma.paymentTransaction.findMany({ where: { paymentId: card.id, type: 'REFUND_ATTEMPT' } });
      expect((await attempts()).map((a) => a.status)).toEqual([status]);
      // The process died before answering: the claim is unanswered, and older than any live refund.
      await ctx.prisma.idempotencyKey.deleteMany({ where: { userId: w.financeA.id, key: idempotencyKey } });
      await ctx.prisma.idempotencyKey.create({
        data: {
          userId: w.financeA.id, key: idempotencyKey, method: 'POST', path, requestHash: bodyFingerprint(body),
          createdAt: new Date(Date.now() - STALE_REFUND_CLAIM_MS - 60_000), expiresAt: new Date(Date.now() + 23 * 60 * 60_000),
        },
      });

      const retry = await call(w.financeA, 'post', path, body, headers);
      expect([retry.status, retry.body.data?.refundedCents]).toEqual([201, 10_000]);
      expect(Number((await paymentRow(card.id)).refundedCents)).toBe(10_000);
      expect(await attempts()).toHaveLength(1);
      expect((await ledger(card.id)).filter((t) => t.type === 'REFUNDED')).toHaveLength(1);
    });

    it('a failed refund of money captured after cancellation is held again, and never counted as paid', async () => {
      const { inv, p, pi } = await stripeOnBooking();
      await ctx.prisma.invoice.update({ where: { id: inv.id }, data: { paidCents: BigInt(0), status: 'VOID' } });
      await ctx.prisma.booking.update({ where: { id: p.bookingId! }, data: { paidAmountCents: BigInt(0), status: 'CANCELLED' } });
      await ctx.prisma.payment.update({
        where: { id: p.id },
        data: { status: 'REFUNDED', gatewayStatus: 'CAPTURED_AFTER_CANCEL', refundedCents: BigInt(40_000), refundedAt: new Date() },
      });
      const re = `re_${uniq()}`;
      await ctx.prisma.paymentTransaction.create({
        data: { tenantId: w.tenants.opA, paymentId: p.id, provider: 'stripe', type: 'REFUNDED', amountCents: BigInt(40_000), currency: 'SAR', providerRef: re, status: 'REFUNDED' },
      });
      const failed = await stripeEvent('refund.failed', { id: re, object: 'refund', amount: 40_000, currency: 'sar', payment_intent: pi, status: 'failed' });
      expect(failed.body.data?.result).toBe('refund reversed');
      const after = await paymentRow(p.id);
      expect([after.status, after.gatewayStatus, Number(after.refundedCents)]).toEqual(['DISPUTED', 'CAPTURED_AFTER_CANCEL', 0]);
      expect(Number((await invoiceRow(inv.id)).paidCents)).toBe(0);
      expect(await bookingPaid(p.bookingId!)).toBe(0);
    });

    it.each([
      ['warning_closed', 'COMPLETED', 40_000],
      ['won', 'COMPLETED', 40_000],
      ['lost', 'DISPUTED', 0],
    ])('a dispute closed as %s leaves the payment %s and %i cents counted', async (outcome, status, counted) => {
      const { b, p, pi } = await stripeOnBooking();
      const dispute = { id: `dp_${uniq()}`, object: 'dispute', payment_intent: pi };
      await stripeEvent('charge.dispute.created', { ...dispute, status: 'needs_response' });
      expect(await bookingPaid(b.id)).toBe(40_000);
      await stripeEvent('charge.dispute.closed', { ...dispute, status: outcome });
      expect((await paymentRow(p.id)).status).toBe(status);
      expect(await bookingPaid(b.id)).toBe(counted);
    });

    it('a refund reported during an open dispute comes off once, and losing the dispute takes only the rest', async () => {
      const { b, pi } = await stripeOnBooking();
      const dispute = { id: `dp_${uniq()}`, object: 'dispute', payment_intent: pi };
      await stripeEvent('charge.dispute.created', { ...dispute, status: 'needs_response' });
      // An attempt-free payment, so no provider call is made to settle anything.
      const synced = await stripeEvent('charge.refunded', {
        id: `ch_${uniq()}`, object: 'charge', payment_intent: pi, amount: 40_000, amount_refunded: 10_000, amount_captured: 40_000, captured: true, currency: 'sar',
      });
      expect(synced.body.data?.result).toBe('refund recorded on held payment');
      expect(await bookingPaid(b.id)).toBe(30_000);
      await stripeEvent('charge.dispute.closed', { ...dispute, status: 'lost' });
      expect(await bookingPaid(b.id)).toBe(0);
    });

    it('a failed refund that was made at the provider directly is reversed, once', async () => {
      const { inv, card } = await paidByCard(1000, 300);
      await ctx.prisma.payment.update({ where: { id: card.id }, data: { refundedCents: BigInt(10_000), status: 'PARTIALLY_REFUNDED' } });
      await ctx.prisma.invoice.update({ where: { id: inv.id }, data: { paidCents: BigInt(20_000) } });
      const refundRef = `re_${uniq()}`;
      const spy = vi.spyOn(SandboxProvider.prototype, 'listRefunds').mockResolvedValue([
        { providerRef: refundRef, amountCents: BigInt(10_000), status: 'failed' },
      ] as any);
      try {
        const event = { providerRef: card.gatewayRef, refundRef, amountCents: 10_000 };
        expect((await sandboxEvent('payment.refund_failed', event)).body.data?.result).toBe('refund reversed');
        expect((await sandboxEvent('payment.refund_failed', event)).body.data?.result).toMatch(/^ignored/);
      } finally {
        spy.mockRestore();
      }
      const after = await paymentRow(card.id);
      expect([after.status, Number(after.refundedCents)]).toEqual(['COMPLETED', 0]);
      expect(Number((await invoiceRow(inv.id)).paidCents)).toBe(30_000);
    });

    it('paying a supplier invoice linked to a booking does not count as the customer paying', async () => {
      const b = await booking(1000);
      const vendor = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Hotel', subtotal: 300, bookingId: b.id, type: 'VENDOR' });
      await ok(w.opA, 'put', `/finance/invoices/${vendor.id}/issue`);
      const pay = await ok(w.financeA, 'post', `/finance/invoices/${vendor.id}/payments`, { amount: 300, method: 'bank_transfer' });
      expect((await invoiceRow(vendor.id)).status).toBe('PAID');
      expect((await paymentRow(pay.id)).bookingId).toBeNull();
      expect(await bookingPaid(b.id)).toBe(0);
    });

    it('pointing an invoice at a booking follows the rules of making one for it', async () => {
      const b = await booking(2000, 500);
      const loose = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Loose', subtotal: 2000 });
      await ok(w.opA, 'put', `/finance/invoices/${loose.id}`, { bookingId: b.id });
      expect(Number((await invoiceRow(loose.id)).paidCents)).toBe(50_000);

      const second = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Second', subtotal: 2000 });
      const refused = await call(w.opA, 'put', `/finance/invoices/${second.id}`, { bookingId: b.id });
      expect([refused.status, refused.body.error?.code]).toEqual([409, 'BOOKING_HAS_LIVE_INVOICE']);
      // The deposit is on the first invoice now, so that one cannot be moved to another booking.
      const other = await booking(2000);
      expect((await call(w.opA, 'put', `/finance/invoices/${loose.id}`, { bookingId: other.id })).status).toBe(400);
    });

    it('losing a dispute over part of a payment takes that part, and the rest can still be refunded', async () => {
      const { b, inv, p, pi } = await stripeOnBooking();
      const dispute = { id: `dp_${uniq()}`, object: 'dispute', payment_intent: pi, amount: 15_000, currency: 'sar' };
      await stripeEvent('charge.dispute.created', { ...dispute, status: 'needs_response' });
      await stripeEvent('charge.dispute.closed', { ...dispute, status: 'lost' });
      const after = await paymentRow(p.id);
      expect([after.status, after.gatewayStatus, Number(after.chargebackCents), Number(after.refundedCents)]).toEqual(['COMPLETED', 'DISPUTE_LOST', 15_000, 0]);
      expect([await bookingPaid(b.id), Number((await invoiceRow(inv.id)).paidCents)]).toEqual([25_000, 25_000]);

      // The same closing event under another event id changes nothing.
      expect((await stripeEvent('charge.dispute.closed', { ...dispute, status: 'lost' })).body.data?.result).toMatch(/^ignored/);
      expect(await bookingPaid(b.id)).toBe(25_000);

      // Refunds are limited to what is left; returning all of it closes the payment.
      const synced = await stripeEvent('charge.refunded', {
        id: `ch_${uniq()}`, object: 'charge', payment_intent: pi, amount: 40_000, amount_refunded: 25_000, amount_captured: 40_000, captured: true, currency: 'sar',
      });
      expect(synced.body.data?.result).toMatch(/refund/);
      expect((await paymentRow(p.id)).status).toBe('REFUNDED');
      expect([await bookingPaid(b.id), Number((await invoiceRow(inv.id)).paidCents)]).toEqual([0, 0]);
    });

    it('a refund cannot return money a lost dispute already took', async () => {
      const { card } = await paidByCard(1000, 300);
      await ctx.prisma.payment.update({ where: { id: card.id }, data: { chargebackCents: BigInt(10_000) } });
      const over = await call(w.financeA, 'post', `/payments/${card.id}/refund`, { amount: 250 }, key());
      expect(over.status).toBe(400);
      const rest = await ok(w.financeA, 'post', `/payments/${card.id}/refund`, {}, key());
      expect([rest.status, rest.refundedCents, rest.chargebackCents]).toEqual(['REFUNDED', 20_000, 10_000]);
    });

    it('the hold lasts until every dispute on the payment is closed', async () => {
      const { b, p, pi } = await stripeOnBooking();
      const one = { id: `dp_${uniq()}`, object: 'dispute', payment_intent: pi, amount: 10_000, currency: 'sar' };
      const two = { ...one, id: `dp_${uniq()}`, amount: 5_000 };
      await stripeEvent('charge.dispute.created', { ...one, status: 'needs_response' });
      await stripeEvent('charge.dispute.created', { ...two, status: 'needs_response' });
      await stripeEvent('charge.dispute.closed', { ...one, status: 'lost' });
      let row = await paymentRow(p.id);
      expect([row.status, row.gatewayStatus, await bookingPaid(b.id)]).toEqual(['DISPUTED', 'DISPUTE_OPEN', 30_000]);
      await stripeEvent('charge.dispute.closed', { ...two, status: 'won' });
      row = await paymentRow(p.id);
      expect([row.status, Number(row.chargebackCents), await bookingPaid(b.id)]).toEqual(['COMPLETED', 10_000, 30_000]);
    });

    it('a dispute whose closing event arrives before its opening event is settled once and leaves no hold', async () => {
      const { b, p, pi } = await stripeOnBooking();
      const dispute = { id: `dp_${uniq()}`, object: 'dispute', payment_intent: pi, amount: 15_000, currency: 'sar' };
      expect((await stripeEvent('charge.dispute.closed', { ...dispute, status: 'lost' })).body.data?.result).toBe('dispute lost');
      expect((await stripeEvent('charge.dispute.created', { ...dispute, status: 'needs_response' })).body.data?.result).toMatch(/^ignored/);
      expect([(await paymentRow(p.id)).status, await bookingPaid(b.id)]).toEqual(['COMPLETED', 25_000]);
    });

    it('open card attempts on a booking and on its invoice reserve the same balance', async () => {
      const b = await booking(1000);
      const early = await ok(w.opA, 'post', '/payments/intents', { bookingId: b.id, amount: 600 });
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
      expect((await call(w.opA, 'post', '/payments/intents', { invoiceId: inv.id, amount: 500 })).status).toBe(400);
      await ok(w.opA, 'post', '/payments/intents', { invoiceId: inv.id, amount: 400 });
      expect((await call(w.opA, 'post', '/payments/intents', { bookingId: b.id, amount: 1 })).status).toBe(400);
      // Abandoning the first attempt frees its part again.
      await ok(w.opA, 'post', `/payments/intents/${early.id}/cancel`, {});
      await ok(w.opA, 'post', '/payments/intents', { bookingId: b.id, amount: 600 });
    });

    it('simultaneous attempts on a booking and its invoice cannot both take the full balance', async () => {
      const b = await booking(1000);
      const inv = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`);
      // The provider answers slowly, so the second request arrives while the first is still open.
      const real = SandboxProvider.prototype.createIntent;
      const spy = vi.spyOn(SandboxProvider.prototype, 'createIntent').mockImplementation(async function (this: SandboxProvider, input) {
        await sleep(500);
        return real.call(this, input);
      });
      try {
        const results = await Promise.all([
          call(w.opA, 'post', '/payments/intents', { bookingId: b.id }).then((r) => r.status),
          call(w.opA, 'post', '/payments/intents', { invoiceId: inv.id }).then((r) => r.status),
        ]);
        expect(results.sort()).toEqual([201, 400]);
      } finally {
        spy.mockRestore();
      }
    });

    it('a deleted person whose details could not be removed at the provider is retried until they are', async () => {
      const service = ctx.app.get(PaymentsService);
      const gone = await ctx.prisma.user.findUniqueOrThrow({ where: { id: w.travelerA.id } });
      const { id: _id, createdAt: _c, updatedAt: _u, ...copy } = gone;
      const user = await ctx.prisma.user.create({
        data: { ...copy, email: `gone-${uniq()}@example.test`, phone: null, deletedAt: new Date(Date.now() - 3_600_000) } as any,
      });
      const customer = (userId: string) =>
        ctx.prisma.paymentCustomer.create({ data: { userId, provider: 'stripe', providerCustomerId: `cus_${uniq()}`, livemode: false } });
      const due = await customer(user.id);
      const active = await customer(w.financeA.id);
      const spy = vi.spyOn(service.stripe, 'redactCustomer').mockRejectedValueOnce(new Error('Stripe is down')).mockResolvedValue();
      const row = () => ctx.prisma.paymentCustomer.findUniqueOrThrow({ where: { id: due.id } });
      try {
        expect(await service.retryCustomerRedactions()).toEqual({ redacted: 0, failed: 1, skipped: 0 });
        expect([(await row()).redactedAt, (await row()).redactionAttempts]).toEqual([null, 1]);
        // Not again before its time.
        expect(await service.retryCustomerRedactions()).toEqual({ redacted: 0, failed: 0, skipped: 0 });
        await ctx.prisma.paymentCustomer.update({ where: { id: due.id }, data: { redactionNextAt: new Date(Date.now() - 1000) } });
        const both = await Promise.all([service.retryCustomerRedactions(), service.retryCustomerRedactions()]);
        expect(both.map((r) => r.redacted).sort()).toEqual([0, 1]);
        expect((await row()).redactedAt).not.toBeNull();
        expect(await service.retryCustomerRedactions()).toEqual({ redacted: 0, failed: 0, skipped: 0 });
        // Someone who still has an account is never touched.
        expect(spy.mock.calls.map(([id]) => id)).not.toContain(active.providerCustomerId);
      } finally {
        spy.mockRestore();
        // Other files look people up in the same database.
        await ctx.prisma.paymentCustomer.deleteMany({ where: { id: { in: [due.id, active.id] } } });
        await ctx.prisma.user.delete({ where: { id: user.id } });
      }
    });
  });

  describe('B13: money moved by generate-invoice is in the payment ledger', () => {
    it('moves from the booking and from a voided invoice, and a carried legacy deposit, are all recorded', async () => {
      const b = await booking(2000, 500);
      const first = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      const deposit = await ctx.prisma.payment.findFirstOrThrow({ where: { bookingId: b.id, gateway: 'booking_deposit' } });
      let moves = (await ledger(deposit.id)).filter((t) => t.type === 'MOVED_TO_INVOICE');
      expect(moves.map((t) => [(t.payload as any)?.fromInvoiceId ?? null, (t.payload as any)?.toInvoiceId, Number(t.amountCents), t.actorId])).toEqual([
        [null, first.id, 50_000, w.opA.id],
      ]);

      await ok(w.opA, 'put', `/finance/invoices/${first.id}/issue`);
      await ok(w.opA, 'put', `/finance/invoices/${first.id}/void`);
      const second = await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`);
      moves = (await ledger(deposit.id)).filter((t) => t.type === 'MOVED_TO_INVOICE');
      expect(moves.map((t) => [(t.payload as any)?.fromInvoiceId ?? null, (t.payload as any)?.toInvoiceId])).toEqual([
        [null, first.id],
        [first.id, second.id],
      ]);

      // An older booking whose deposit was never recorded as a payment row.
      const legacy = await booking(1000);
      await ctx.prisma.booking.update({ where: { id: legacy.id }, data: { paidAmountCents: BigInt(12_000), status: 'PARTIALLY_PAID' } });
      const inv = await ok(w.opA, 'post', `/bookings/${legacy.id}/generate-invoice`);
      expect(inv.paidCents).toBe(12_000);
      const carried = await ctx.prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, gateway: 'booking_deposit' } });
      expect((await ledger(carried.id)).map((t) => [t.type, Number(t.amountCents)])).toEqual([['DEPOSIT_CARRIED', 12_000]]);
    });
  });

  describe('B14: legacy visa document import', () => {
    it('an invalid addedAt does not fail the import; a valid one is kept', async () => {
      const v = await ok(w.visaA, 'post', '/compliance/visas', { applicantName: 'Legacy Dates' });
      await ctx.prisma.visaApplication.update({
        where: { id: v.id },
        data: {
          documents: [
            { name: 'Old passport', type: 'PASSPORT', status: 'MISSING', addedAt: 'not a date' },
            { name: 'Old photo', type: 'PHOTO', status: 'MISSING', addedAt: '2025-02-01T10:00:00.000Z' },
          ],
        },
      });
      const res = await call(w.visaA, 'get', `/compliance/visas/${v.id}/documents`);
      expect(res.status).toBe(200);
      const docs = res.body.data;
      expect(docs.map((d: any) => d.name)).toEqual(['Old photo', 'Old passport']);
      expect(docs[0].createdAt).toBe('2025-02-01T10:00:00.000Z');
    });

    it('an application whose document rows were all deleted does not re-import its legacy list; the clearing is attributed', async () => {
      const v = await ok(w.visaA, 'post', '/compliance/visas', { applicantName: 'Legacy Deleted' });
      const doc = await ok(w.visaA, 'post', `/compliance/visas/${v.id}/documents`, { name: 'Passport', type: 'PASSPORT' });
      await ok(w.visaA, 'delete', `/compliance/visas/${v.id}/documents/${doc.id}`);
      // Older data: the legacy list was never emptied.
      await ctx.prisma.visaApplication.update({
        where: { id: v.id },
        data: { documents: [{ name: 'Passport', type: 'PASSPORT', status: 'MISSING' }] },
      });
      expect(await ok(w.visaA, 'get', `/compliance/visas/${v.id}/documents`)).toEqual([]);
      expect((await ctx.prisma.visaApplication.findUniqueOrThrow({ where: { id: v.id } })).documents).toEqual([]);
      const cleared = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'UPDATE', resource: 'visa_document', resourceId: v.id } });
      expect([(cleared.metadata as any)?.legacyDocumentsCleared, cleared.actorId]).toEqual([true, w.visaA.id]);
    });
  });

  it('an invoice sent with only its lines totals them; a given subtotal still wins', async () => {
    const make = (body: Record<string, unknown>) => ok(w.financeA, 'post', '/finance/invoices', { clientName: 'Lines', currency: 'SAR', ...body });
    const cents = async (body: Record<string, unknown>) => Number((await invoiceRow((await make(body)).id)).totalCents);
    // Exactly what the mobile form sends.
    expect(await cents({ lineItems: [{ description: 'Service', quantity: 1, unitPriceCents: 150_050 }] })).toBe(150_050);
    expect(
      await cents({
        taxCents: 500,
        lineItems: [
          { description: 'Rooms', qty: 3, unitPrice: 19.99 },
          { description: 'Guide', totalCents: 2_000 },
        ],
      }),
    ).toBe(5_997 + 2_000 + 500);
    expect(await cents({ subtotalCents: 900, lineItems: [{ description: 'Service', qty: 1, unitPriceCents: 700 }] })).toBe(900);
  });

  describe('money held for another amount than its record', () => {
    const issued = async () => {
      const inv = await ok(w.financeA, 'post', '/finance/invoices', { issuedToName: `Held ${uniq()}`, subtotal: 500 });
      await ok(w.financeA, 'put', `/finance/invoices/${inv.id}/issue`);
      return inv;
    };

    it.each([
      ['less', 10_000],
      ['more', 60_000],
    ])('a capture of %s is refundable up to what was captured, then closed, and never touches the invoice', async (_, took) => {
      const inv = await issued();
      const intent = await ok(w.financeA, 'post', '/payments/intents', { invoiceId: inv.id, amount: 500 });
      const { gatewayRef } = await paymentRow(intent.id);
      const event = await sandboxEvent('payment.captured', { providerRef: gatewayRef, amountCents: took });
      expect(event.body.data?.result).toBe('held: amount mismatch');
      const refund = (body: Record<string, unknown>) => call(w.financeA, 'post', `/payments/${intent.id}/refund`, { reason: 'held', ...body }, key());

      expect((await refund({ amount: took / 100 + 1 })).status).toBe(400);
      expect((await refund({ amount: 40 })).status).toBeLessThan(300);
      expect([(await paymentRow(intent.id)).status, Number((await paymentRow(intent.id)).refundedCents)]).toEqual(['DISPUTED', 4_000]);
      expect((await refund({})).status).toBeLessThan(300);
      const row = await paymentRow(intent.id);
      expect([row.status, row.gatewayStatus, Number(row.refundedCents)]).toEqual(['REFUNDED', 'AMOUNT_MISMATCH', took]);
      expect((await refund({})).status).toBe(400);
      const after = await invoiceRow(inv.id);
      expect([after.status, Number(after.paidCents)]).toEqual(['ISSUED', 0]);
    });

    it('a refund made at the provider closes the hold once everything captured is returned', async () => {
      const inv = await issued();
      const pi = `pi_${uniq()}`;
      const p = await ctx.prisma.payment.create({
        data: { tenantId: w.tenants.opA, invoiceId: inv.id, amountCents: BigInt(50_000), currency: 'SAR', gateway: 'stripe', gatewayRef: pi, idempotencyKey: `held-${uniq()}`, status: 'PENDING' },
      });
      const charge = (refunded: number) =>
        stripeEvent('charge.refunded', { id: `ch_${pi}`, object: 'charge', payment_intent: pi, amount: 100, amount_refunded: refunded, amount_captured: 100, captured: true, currency: 'usd' });
      await charge(50);
      const held = await paymentRow(p.id);
      expect([held.status, Number(held.capturedCents), held.capturedCurrency, Number(held.refundedCents)]).toEqual(['DISPUTED', 100, 'USD', 50]);
      expect((await charge(100)).body.data?.result).toBe('held payment refunded');
      expect((await paymentRow(p.id)).status).toBe('REFUNDED');
      expect(Number((await invoiceRow(inv.id)).paidCents)).toBe(0);
    });
  });

  describe('bookings invoiced through finance', () => {
    it('a currency stored in lower case is the same currency: one deposit, on the invoice', async () => {
      for (const path of ['generate', 'finance']) {
        const b = await booking(1000, 400);
        await ctx.prisma.booking.update({ where: { id: b.id }, data: { currency: 'sar' } });
        const inv =
          path === 'generate'
            ? await ok(w.opA, 'post', `/bookings/${b.id}/generate-invoice`)
            : await ok(w.opA, 'post', '/finance/invoices', { bookingId: b.id, issuedToName: 'X', subtotal: 1000 });
        const row = await invoiceRow(inv.id);
        expect([path, row.currency, Number(row.paidCents)]).toEqual([path, 'SAR', 40_000]);
        const payments = await ctx.prisma.payment.findMany({ where: { bookingId: b.id } });
        expect(payments.map((x) => Number(x.amountCents))).toEqual([40_000]);
      }
    });

    it('a cancelled booking takes no new invoice, and an invoice cannot be moved onto it', async () => {
      const b = await booking(1000, 400);
      const loose = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'X', subtotal: 1000 });
      await ok(w.opA, 'post', `/bookings/${b.id}/cancel`, { reason: 'x' });
      expect((await call(w.opA, 'post', '/finance/invoices', { bookingId: b.id, issuedToName: 'X', subtotal: 1000 })).status).toBe(400);
      expect((await call(w.opA, 'put', `/finance/invoices/${loose.id}`, { bookingId: b.id })).status).toBe(400);
      expect(await ctx.prisma.invoice.count({ where: { bookingId: b.id } })).toBe(0);
    });
  });
});
