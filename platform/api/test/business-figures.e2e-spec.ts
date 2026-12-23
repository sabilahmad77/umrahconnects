import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TenantType } from '@prisma/client';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { saudiToday } from '../src/common/dates';
import { saudiMonths } from '../src/common/saudi-time';

/**
 * The figures people run their business on. One organization of each kind is seeded with every
 * kind of money record, in several currencies; the expected totals below are worked out by hand
 * from the comments beside the rows, not with the code under test.
 */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const DAY = 86_400_000;

describe('business figures', () => {
  let ctx: TestContext;
  let w: World;
  /** The fixture accounts, moved into organizations of their own so no other record is counted. */
  const org: Record<'operator' | 'hotel' | 'transport' | 'visa' | 'dollars' | 'empty', string> = {} as any;
  let adminBefore: any;
  let statsBefore: any;

  const get = async (a: Actor, path: string) => {
    const res = await ctx.http().get(api(path)).set(bearer(a));
    if (res.status !== 200) throw new Error(`GET ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  };
  const accounts: Record<string, Actor> = {};
  const account = async (key: keyof typeof org, type: TenantType, role: string) => {
    const tenant = await ctx.prisma.tenant.create({
      data: { slug: `figures-${key}-${uniq()}`, name: `Figures ${key}`, type, status: 'ACTIVE', email: `${uniq()}@example.test`, country: 'SA' },
    });
    org[key] = tenant.id;
    const { RbacService } = await import('../src/modules/rbac/rbac.service');
    const template = await ctx.prisma.user.findUniqueOrThrow({ where: { id: w.opA.id } });
    const email = `${key}-${uniq()}@figures.test`;
    const user = await ctx.prisma.user.create({
      data: { tenantId: tenant.id, email, passwordHash: template.passwordHash, firstName: key, lastName: 'Figures', status: 'ACTIVE', emailVerifiedAt: new Date() },
    });
    await ctx.app.get(RbacService).grantSystemRole(user.id, role as any);
    const { PASSWORD } = await import('./fixtures');
    const res = await ctx.http().post(api('/auth/login')).send({ email, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res.body)}`);
    accounts[key] = { id: user.id, email, tenantId: tenant.id, token: res.body.data.accessToken, refreshToken: res.body.data.refreshToken };
  };

  const invoice = (currency: string, status: string, total: number, paid: number, extra: object = {}, tenantId = org.operator) =>
    ctx.prisma.invoice.create({
      data: {
        tenantId, invoiceRef: `INV-F-${uniq()}`, status: status as any, issuedToName: 'Customer', currency,
        subtotalCents: BigInt(total), totalCents: BigInt(total), paidCents: BigInt(paid), ...extra,
      },
    });
  const payment = (currency: string, status: string, amount: number, extra: object = {}) =>
    ctx.prisma.payment.create({
      data: { tenantId: org.operator, amountCents: BigInt(amount), currency, gateway: 'cash', idempotencyKey: uniq(), status: status as any, paidAt: new Date(), ...extra },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    adminBefore = await get(w.superAdmin, '/admin/finance');
    statsBefore = (await get(w.superAdmin, '/admin/stats')).revenue;
    await account('operator', 'OPERATOR', 'OPERATOR_ADMIN');
    await account('hotel', 'VENDOR_HOTEL', 'HOTEL_MANAGER');
    await account('transport', 'VENDOR_TRANSPORT', 'TRANSPORT_MANAGER');
    await account('visa', 'VENDOR_VISA', 'VISA_OFFICER');
    await account('dollars', 'OPERATOR', 'OPERATOR_ADMIN');
    await account('empty', 'OPERATOR', 'OPERATOR_ADMIN');

    const today = saudiToday();
    const paid = await invoice('SAR', 'PAID', 100_000, 100_000, { dueAt: new Date(today.getTime() - 5 * DAY) });
    const part = await invoice('SAR', 'PARTIALLY_PAID', 50_000, 20_000, { dueAt: new Date(today.getTime() - DAY) }); // due yesterday
    await invoice('SAR', 'ISSUED', 30_000, 0, { dueAt: today }); // due today: not late yet
    const late = await invoice('SAR', 'OVERDUE', 25_050, 5_050);
    await invoice('SAR', 'DRAFT', 70_000, 0, { dueAt: new Date(today.getTime() - DAY) });
    await invoice('SAR', 'VOID', 40_000, 0, { dueAt: new Date(today.getTime() - DAY) });
    const cancelled = await invoice('SAR', 'CANCELLED', 90_000, 10_000); // paid money not given back
    const supplier = await invoice('SAR', 'ISSUED', 500_000, 100_000, { type: 'VENDOR', dueAt: new Date(today.getTime() - DAY) }); // money going out
    await invoice('SAR', 'ISSUED', 6_000, 0, { type: 'CREDIT_NOTE' });
    const dollars = await invoice('USD', 'PAID', 80_000, 80_000);
    await invoice('USD', 'SENT', 12_000, 0);
    const oldCode = await invoice('usd', 'PARTIALLY_PAID', 9_000, 3_000); // a code stored in lower case
    await invoice('EUR', 'DRAFT', 3_333, 0);

    await payment('SAR', 'COMPLETED', 100_000, { invoiceId: paid.id });
    await payment('SAR', 'PARTIALLY_REFUNDED', 25_000, { invoiceId: part.id, refundedCents: 5_000n });
    await payment('SAR', 'DISPUTED', 5_050, { invoiceId: late.id, gatewayStatus: 'DISPUTE_OPEN' });
    await payment('SAR', 'REFUNDED', 10_000, { invoiceId: late.id, refundedCents: 10_000n });
    await payment('SAR', 'COMPLETED', 10_000, { invoiceId: cancelled.id });
    await payment('SAR', 'COMPLETED', 100_000, { invoiceId: supplier.id });
    await payment('USD', 'COMPLETED', 80_000, { invoiceId: dollars.id });
    await payment('usd', 'COMPLETED', 3_000, { invoiceId: oldCode.id });
    await payment('SAR', 'FAILED', 999_999, { invoiceId: part.id });
    await payment('SAR', 'PENDING', 999_999, { invoiceId: part.id });

    const listingBooking = async (currency: string) => {
      const id = (await ctx.prisma.$queryRaw<{ id: string }[]>`SELECT gen_random_uuid()::text AS id`)[0].id;
      return { listingBookingId: id, currency };
    };
    const market = async (currency: string, status: string, amount: number, extra: object = {}) =>
      payment(currency, status, amount, { ...(await listingBooking(currency)), ...extra });
    await market('SAR', 'COMPLETED', 40_000);
    await market('SAR', 'DISPUTED', 7_500, { gatewayStatus: 'DISPUTE_OPEN' }); // still held by us
    await market('SAR', 'DISPUTED', 6_000, { gatewayStatus: 'DISPUTE_LOST', chargebackCents: 6_000n });
    await market('SAR', 'REFUNDED', 2_000, { refundedCents: 2_000n });
    await market('EUR', 'PARTIALLY_REFUNDED', 20_000, { refundedCents: 8_000n });
    // Asked for SAR 100, the provider took USD 90: waits for a refund, counts for no booking.
    await market('SAR', 'DISPUTED', 10_000, { gatewayStatus: 'AMOUNT_MISMATCH', capturedCents: 9_000n, capturedCurrency: 'USD' });

    const plan = (currency: string, status: string, commission: number) =>
      ctx.prisma.budgetPlan.create({
        data: { tenantId: org.operator, planRef: `BP-F-${uniq()}`, clientName: 'Client', currency, status: status as any, commissionCents: BigInt(commission) },
      });
    await plan('SAR', 'ACCEPTED', 10_000);
    await plan('SAR', 'COMPLETED', 5_000);
    await plan('USD', 'ACCEPTED', 4_000);
    await plan('SAR', 'PROPOSED', 99_900);
    await plan('SAR', 'CANCELLED', 99_900);

    await invoice('USD', 'SENT', 5_000, 0, {}, org.dollars);

    const hotel = await ctx.prisma.hotel.create({ data: { tenantId: org.hotel, name: `Figures ${uniq()}`, city: 'Makkah' } as any });
    const stay = (currency: string, status: string, amount: number) =>
      ctx.prisma.hotelBooking.create({
        data: { tenantId: org.hotel, hotelId: hotel.id, guestName: 'Guest', checkIn: today, checkOut: new Date(today.getTime() + DAY), currency, status, totalAmountCents: BigInt(amount) } as any,
      });
    await stay('SAR', 'CONFIRMED', 15_000);
    await stay('SAR', 'CANCELLED', 90_000);
    await stay('USD', 'CHECKED_IN', 20_000);
    const vehicle = await ctx.prisma.vehicle.create({ data: { tenantId: org.transport, type: 'VAN', plateNumber: `F-${uniq()}`, capacity: 6 } as any });
    const trip = (currency: string, status: string, amount: number) =>
      ctx.prisma.transportAssignment.create({ data: { tenantId: org.transport, vehicleId: vehicle.id, scheduledAt: new Date(), currency, status, priceCents: BigInt(amount) } as any });
    await trip('SAR', 'COMPLETED', 30_000);
    await trip('EUR', 'SCHEDULED', 11_000);
    await trip('EUR', 'CANCELLED', 90_000);
    const visa = (currency: string, status: string, amount: number) =>
      ctx.prisma.visaApplication.create({ data: { tenantId: org.visa, applicationNumber: `V-F-${uniq()}`, regulatorySystem: 'NUSUK_MASAR', currency, status: status as any, priceCents: BigInt(amount) } });
    await visa('SAR', 'APPROVED', 35_000);
    await visa('USD', 'SUBMITTED', 12_500);
    await visa('USD', 'REJECTED', 90_000);

    // One booking in the last millisecond of each Saudi month, and one in the first of the next.
    for (const { start } of saudiMonths(3)) {
      for (const createdAt of [new Date(start.getTime() - 1), start]) {
        await ctx.prisma.booking.create({ data: { tenantId: org.operator, bookingRef: `UC-F-${uniq()}`, status: 'CONFIRMED', totalAmountCents: 100n, createdAt } });
      }
    }
  });
  afterAll(async () => ctx?.close());

  // SAR collected 1000 + 200 + 50.50 + 100 = 1350.50; owed 300 + 300 + 200 = 800.
  // USD collected 800 + 30 = 830; owed 120 + 60 = 180.
  it('finance totals: one currency at a time, customer invoices only', async () => {
    const summary = await get(accounts.operator, '/finance/summary');
    expect(summary).toMatchObject({
      currency: 'SAR', paid: { amountCents: 135_050, count: 1 }, outstanding: { amountCents: 80_000, count: 3 }, draft: { amountCents: 70_000, count: 1 },
    });
    expect(summary.otherCurrencies).toMatchObject([
      { currency: 'EUR', collectedCents: 0, outstandingCents: 0, draftCents: 3_333 },
      { currency: 'USD', collectedCents: 83_000, outstandingCents: 18_000, draftCents: 0 },
    ]);
    expect(await get(accounts.operator, '/finance/stats')).toEqual(summary);
  });

  it('finance dashboard: invoice counts, commission and marketplace payments', async () => {
    const stats = await get(accounts.operator, '/finance/dashboard-stats');
    expect(stats.invoiceCounts).toEqual({ draft: 2, sent: 2, partial: 2, paid: 2, overdue: 2 });
    expect([stats.sentCount, stats.partialCount, stats.overdueCount]).toEqual([2, 2, 2]);
    expect(stats.commissionEarnedCents).toBe(15_000);
    // 400 paid and 75 under an open dispute; the hold and the lost dispute count for nothing.
    expect(stats.marketplace).toEqual({ amountCents: 47_500, count: 2 });
    expect(stats.otherCurrencies.map((c: any) => [c.currency, c.commissionCents, c.marketplaceCents])).toEqual([['EUR', 0, 12_000], ['USD', 4_000, 0]]);
  });

  it('late invoices: the filter finds what the dashboard counts, and each row says so', async () => {
    const late = await get(accounts.operator, '/finance/invoices?status=OVERDUE&type=CUSTOMER');
    expect(late.items.map((i: any) => i.totalCents).sort()).toEqual([25_050, 50_000]);
    expect(late.items.every((i: any) => i.isOverdue)).toBe(true);
    const all = await get(accounts.operator, '/finance/invoices?type=CUSTOMER&limit=50');
    expect(all.items.filter((i: any) => i.isOverdue)).toHaveLength(2);
    expect((await get(accounts.operator, '/finance/invoices?status=OVERDUE&search=nothing-like-this')).total).toBe(0);
  });

  it('reports show the same money as the finance pages', async () => {
    const overview = await get(accounts.operator, '/reports/overview');
    expect([overview.currency, overview.revenuePaidCents, overview.revenueOutstandingCents]).toEqual(['SAR', 135_050, 80_000]);
    expect(overview.otherCurrencies).toMatchObject([
      { currency: 'EUR', collectedCents: 0, outstandingCents: 0 }, { currency: 'USD', collectedCents: 83_000, outstandingCents: 18_000 },
    ]);
    const finance = await get(accounts.operator, '/reports/finance');
    expect(finance).toMatchObject({
      currency: 'SAR', collectedCents: 135_050, paid: { amountCents: 100_000, count: 1 }, outstanding: { amountCents: 80_000, count: 3 }, draft: { amountCents: 70_000, count: 1 },
    });
    expect(finance.otherCurrencies[1]).toMatchObject({ currency: 'USD', collectedCents: 83_000, paidCents: 80_000, paidCount: 1, outstandingCount: 2 });
  });

  it('the report file writes amounts with their currency, not in hundredths', async () => {
    const res = await ctx.http().get(api('/reports/export')).set(bearer(accounts.operator));
    expect(res.status).toBe(200);
    const rows = res.text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.split(',').map((c) => c.replace(/^"|"$/g, '')));
    expect(rows[0]).toEqual(['Section', 'Metric', 'Value', 'Currency']);
    for (const row of [
      ['Finance', 'Collected on invoices', '1350.50', 'SAR'], ['Finance', 'Still owed', '800.00', 'SAR'], ['Finance', 'Open invoices', '3', 'SAR'],
      ['Finance', 'Invoices paid in full', '1000.00', 'SAR'], ['Finance', 'Drafts', '33.33', 'EUR'],
      ['Finance', 'Collected on invoices', '830.00', 'USD'], ['Finance', 'Still owed', '180.00', 'USD'],
    ]) expect(rows).toContainEqual(row);
    expect(res.text).not.toMatch(/Cents/);
  });

  it('bookings per month follow Saudi months', async () => {
    const { monthlyTrend, total } = await get(accounts.operator, '/reports/bookings');
    expect(total).toBe(6);
    expect(monthlyTrend.map((m: any) => m.month)).toEqual(saudiMonths(6).map((m) => m.month));
    expect(monthlyTrend.map((m: any) => m.count)).toEqual([0, 0, 1, 2, 2, 1]);
  });

  it('booked values name every currency', async () => {
    const hotel = await get(accounts.hotel, '/hotels/stats');
    expect(hotel.bookedValue).toEqual({ currency: 'SAR', amountCents: 15_000, count: 1 });
    expect(hotel.otherBookedValue).toEqual([{ currency: 'USD', amountCents: 20_000, count: 1 }]);
    const transport = await get(accounts.transport, '/transport/stats');
    expect(transport.bookedValue).toEqual({ currency: 'SAR', amountCents: 30_000, count: 1 });
    expect(transport.otherBookedValue).toEqual([{ currency: 'EUR', amountCents: 11_000, count: 1 }]);
    const visa = await get(accounts.visa, '/compliance/visas/dashboard-stats');
    expect(visa.bookedValue).toEqual({ currency: 'SAR', amountCents: 35_000, count: 1 });
    expect(visa.otherBookedValue).toEqual([{ currency: 'USD', amountCents: 12_500, count: 1 }]);
  });

  it('an organization that bills only in dollars sees dollars; one with nothing sees zero', async () => {
    expect(await get(accounts.dollars, '/reports/overview')).toMatchObject({ currency: 'USD', revenuePaidCents: 0, revenueOutstandingCents: 5_000, otherCurrencies: [] });
    expect(await get(accounts.empty, '/finance/summary')).toMatchObject({ currency: 'SAR', paid: { amountCents: 0, count: 0 }, otherCurrencies: [] });
    expect((await get(accounts.empty, '/finance/dashboard-stats')).marketplace).toEqual({ amountCents: 0, count: 0 });
  });

  it('the platform totals grow by exactly what was seeded, currency by currency', async () => {
    const none = { receivedCents: 0, returnedCents: 0, netCents: 0, payments: 0, outstandingCents: 0, openInvoices: 0 };
    const after = await get(w.superAdmin, '/admin/finance');
    const change = (currency: string) => {
      const find = (r: any) => r.currencies.find((c: any) => c.currency === currency) ?? none;
      const [a, b] = [find(after), find(adminBefore)];
      return Object.fromEntries(Object.keys(none).map((k) => [k, a[k] - b[k]]));
    };
    // Received 1000 + 250 + 50.50 + 100 + 100 + 400 + 75 + 60 + 20; returned 50 + 100 + 60 + 20.
    // The SAR 1000 paid to a supplier is not income.
    expect(change('SAR')).toEqual({ receivedCents: 205_550, returnedCents: 23_000, netCents: 182_550, payments: 9, outstandingCents: 80_000, openInvoices: 3 });
    // 800 + 30 + the USD 90 the provider took by mistake; 180 owed here and 50 to the dollar organization.
    expect(change('USD')).toEqual({ receivedCents: 92_000, returnedCents: 0, netCents: 92_000, payments: 3, outstandingCents: 23_000, openInvoices: 3 });
    expect(change('EUR')).toEqual({ receivedCents: 20_000, returnedCents: 8_000, netCents: 12_000, payments: 1, outstandingCents: 0, openInvoices: 0 });
    expect(new Set(after.currencies.map((c: any) => c.currency)).size).toBe(after.currencies.length);
    expect(after.currencies.every((c: any) => c.currency === c.currency.toUpperCase())).toBe(true);

    const revenue = (await get(w.superAdmin, '/admin/stats')).revenue;
    expect(revenue.currency).toBe('SAR');
    expect([revenue.collectedCents - statsBefore.collectedCents, revenue.outstandingCents - statsBefore.outstandingCents]).toEqual([135_050, 80_000]);
    expect(revenue.otherCurrencies.find((c: any) => c.currency === 'USD')).toBeTruthy();
  });

  it('commission follows the plan it was agreed on, to the cent', async () => {
    const send = async (method: 'post' | 'put', path: string, body: object) => {
      const res = await ctx.http()[method](api(path)).set(bearer(accounts.empty)).send(body);
      if (res.status >= 300) throw new Error(`${path} → ${res.status} ${JSON.stringify(res.body)}`);
      return res.body.data;
    };
    const make = (body: object) => send('post', '/finance/budget-plans', { clientName: 'Client', ...body });
    const edit = async (body: object, change: object) => {
      const plan = await send('put', `/finance/budget-plans/${(await make(body)).id}`, change);
      return [plan.totalBudgetCents, plan.commissionCents];
    };
    // 1234.57 at 7.5% is 92.59275; 30.00 at 0.35% is 0.105, half a cent, rounded up.
    expect((await make({ totalBudget: 1234.57, commissionRate: 7.5 })).commissionCents).toBe(9_259);
    expect((await make({ totalBudget: 30, commissionRate: 0.35 })).commissionCents).toBe(11);
    // 1000 + 200 becomes 1000 + 500: the total was their sum, so it and the 10% follow.
    expect(await edit({ hotelBudget: 1000, visaBudget: 200, commissionRate: 10 }, { visaBudget: 500 })).toEqual([150_000, 15_000]);
    // A total typed in by hand is not the sum of the parts and stays.
    expect(await edit({ totalBudget: 5000, hotelBudget: 1000, commissionRate: 10 }, { hotelBudget: 2000 })).toEqual([500_000, 50_000]);
    // A commission agreed as an amount has no rate and survives a new total.
    expect(await edit({ totalBudget: 1000, commission: 75 }, { totalBudget: 2000 })).toEqual([200_000, 7_500]);
    expect(await edit({ totalBudget: 1000, commissionRate: 10 }, { commissionRate: null })).toEqual([100_000, 0]);
  });
});
