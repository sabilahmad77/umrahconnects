import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('platform bookings and money totals; traveler export', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());

  const get = (a: Actor, path: string) => ctx.http().get(api(path)).set(bearer(a));
  const booking = (tenantId: string, bookingRef: string, extra: object = {}) =>
    ctx.prisma.booking.create({ data: { tenantId, bookingRef, status: 'CONFIRMED', totalAmountCents: BigInt(150050), notes: 'Private note', ...extra } });

  describe('platform bookings', () => {
    it('names the organization, and keeps its notes out', async () => {
      const ref = `PB-${uniq()}`;
      await booking(w.tenants.opA, ref, { currency: 'USD', paidAmountCents: BigInt(50) });
      const res = await get(w.superAdmin, `/admin/bookings?search=${ref.toLowerCase()}`);
      expect(res.status).toBe(200);
      const org = await ctx.prisma.tenant.findUniqueOrThrow({ where: { id: w.tenants.opA } });
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0]).toMatchObject({
        bookingRef: ref, tenantId: org.id, tenantName: org.name, currency: 'USD', totalAmountCents: 150050, paidAmountCents: 50, travelers: 0,
      });
      expect(JSON.stringify(res.body)).not.toContain('Private note');
    });

    it('finds bookings by organization name, and filters by organization and status together', async () => {
      const tag = uniq();
      await booking(w.tenants.opA, `PB-A-${tag}`);
      await booking(w.tenants.opB, `PB-B-${tag}`, { status: 'CANCELLED' });
      const org = await ctx.prisma.tenant.findUniqueOrThrow({ where: { id: w.tenants.opB } });
      const refs = async (query: string) =>
        (await get(w.superAdmin, `/admin/bookings?limit=200&${query}`)).body.data.items.map((b: any) => b.bookingRef);
      const byName = await refs(`search=${encodeURIComponent(org.name)}`);
      expect(byName).toContain(`PB-B-${tag}`);
      expect(byName).not.toContain(`PB-A-${tag}`);
      expect(await refs(`search=${tag}&tenantId=${w.tenants.opA}`)).toEqual([`PB-A-${tag}`]);
      expect(await refs(`search=${tag}&status=CANCELLED`)).toEqual([`PB-B-${tag}`]);
      expect(await refs(`search=${tag}&tenantId=${w.tenants.opA}&status=CANCELLED`)).toEqual([]);
    });

    it('explains an unknown status', async () => {
      const res = await get(w.superAdmin, '/admin/bookings?status=NOPE');
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('status must be one of');
    });
  });

  it('money totals keep currencies apart, take refunds and lost disputes off, and count only what is still owed', async () => {
    const totals = async (currency: string) => {
      const res = await get(w.superAdmin, '/admin/finance');
      expect(res.status).toBe(200);
      return res.body.data.currencies.find((c: any) => c.currency === currency)
        ?? { receivedCents: 0, returnedCents: 0, netCents: 0, payments: 0, outstandingCents: 0, openInvoices: 0 };
    };
    const pay = (currency: string, amount: number, status: string, extra: object = {}) =>
      ctx.prisma.payment.create({ data: { tenantId: w.tenants.opA, amountCents: BigInt(amount), currency, gateway: 'cash', idempotencyKey: uniq(), status: status as any, ...extra } });
    const invoice = (currency: string, total: number, paid: number, status: string) =>
      ctx.prisma.invoice.create({ data: { tenantId: w.tenants.opB, invoiceRef: `INV-${uniq()}`, status: status as any, issuedToName: 'C', subtotalCents: BigInt(total), totalCents: BigInt(total), paidCents: BigInt(paid), currency } });
    const [sar, usd] = [await totals('SAR'), await totals('USD')];

    await pay('SAR', 1000, 'COMPLETED');
    await pay('SAR', 500, 'PARTIALLY_REFUNDED', { refundedCents: BigInt(200) });
    await pay('SAR', 300, 'DISPUTED', { chargebackCents: BigInt(300) });
    await pay('SAR', 9999, 'FAILED');
    await pay('SAR', 9999, 'PENDING');
    await pay('USD', 700, 'COMPLETED');
    // Recorded as SAR 40.00, but the provider really took USD 30.00.
    await pay('SAR', 4000, 'DISPUTED', { capturedCents: BigInt(3000), capturedCurrency: 'USD' });
    await invoice('SAR', 1000, 400, 'PARTIALLY_PAID');
    await invoice('SAR', 5000, 0, 'DRAFT');
    await invoice('USD', 50, 0, 'SENT');

    const after = await totals('SAR');
    expect(after.receivedCents - sar.receivedCents).toBe(1800);
    expect(after.returnedCents - sar.returnedCents).toBe(500);
    expect(after.netCents - sar.netCents).toBe(1300);
    expect(after.payments - sar.payments).toBe(3);
    expect(after.outstandingCents - sar.outstandingCents).toBe(600);
    expect(after.openInvoices - sar.openInvoices).toBe(1);
    const dollars = await totals('USD');
    expect(dollars.receivedCents - usd.receivedCents).toBe(3700);
    expect(dollars.outstandingCents - usd.outstandingCents).toBe(50);
  });

  describe('traveler export', () => {
    const add = (tenantId: string, firstNameEn: string, extra: object = {}) =>
      ctx.prisma.pilgrim.create({ data: { tenantId, firstNameEn, lastNameEn: 'Export', ...extra } });

    it('holds every match, not one page, and only the organization own travelers', async () => {
      const tag = uniq();
      for (let i = 0; i < 25; i++) await add(w.tenants.opA, `${tag}-${i}`);
      await add(w.tenants.opB, `${tag}-other`);
      await add(w.tenants.opA, `${tag}-deleted`, { deletedAt: new Date() });
      const res = await get(w.opA, `/pilgrims/export?search=${tag}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.text.match(new RegExp(`"${tag}-\\d+"`, 'g'))).toHaveLength(25);
      expect(res.text).not.toContain(`${tag}-other`);
      expect(res.text).not.toContain(`${tag}-deleted`);
    });

    it('follows the status filter, leaves medical and national id details out, and is recorded', async () => {
      const tag = uniq();
      await add(w.tenants.opA, `=${tag}`, { status: 'BOOKED', medicalNotes: 'Private medical', nationalId: 'NID-PRIVATE', lastNameAr: 'الحربي' });
      await add(w.tenants.opA, `${tag}-lead`, { status: 'LEAD' });
      const res = await get(w.opA, `/pilgrims/export?search=${tag}&status=BOOKED`);
      expect(res.status).toBe(200);
      expect(res.text).toContain(`"'=${tag}"`);
      expect(res.text).toContain('الحربي');
      for (const absent of [`${tag}-lead`, 'Private medical', 'NID-PRIVATE']) expect(res.text).not.toContain(absent);
      const entry = await ctx.prisma.auditLog.findFirst({ where: { tenantId: w.tenants.opA, action: 'DATA_EXPORT', resource: 'pilgrim', actorId: w.opA.id }, orderBy: { occurredAt: 'desc' } });
      expect(entry?.metadata).toMatchObject({ rows: 1, status: 'BOOKED', filtered: true });
    });

    it('is refused to accounts that may not export travelers, including staff who can read them', async () => {
      for (const actor of [w.staffA, w.travelerA]) expect((await get(actor, '/pilgrims/export')).status, actor.email).toBe(403);
      expect((await get(w.staffA, '/pilgrims')).status).toBe(200);
    });
  });

  it('a seller profile edit changes what it sends, and clears an emptied optional field', async () => {
    const send = (method: 'post' | 'put', path: string, body: object) => ctx.http()[method](api(path)).set(bearer(w.hotelA)).send(body);
    const made = (await send('post', '/marketplace/vendors', { name: `Seller ${uniq()}`, type: 'HOTEL', email: 'desk@example.test', city: 'Makkah', phone: '+966500000000' })).body.data;
    const res = await send('put', `/marketplace/vendors/${made.id}`, { name: 'Renamed seller', email: 'new@example.test', city: null, phone: null, description: null });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'Renamed seller', email: 'new@example.test', city: null, phone: null, type: made.type });
  });
});
