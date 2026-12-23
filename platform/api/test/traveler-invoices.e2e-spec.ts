import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * A traveler reads the invoices issued to them, and nothing else (D-022). Travelers A and B
 * both have a record at organization A; A also has one at organization B.
 */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
type Method = 'get' | 'post' | 'put' | 'delete';

describe('invoices a traveler can see', () => {
  let ctx: TestContext;
  let w: World;
  let pA: any;
  let pB: any;
  let pAatB: any;
  let linkA: string;
  let pkg: any;

  const call = (a: Actor, method: Method, path: string, body?: object) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    return body ? req.send(body) : req;
  };
  const ok = async (a: Actor, method: Method, path: string, body?: object) => {
    const res = await call(a, method, path, body);
    if (res.status >= 300) throw new Error(`${a.email} ${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  };
  const link = async (op: Actor, pilgrimId: string, traveler: Actor): Promise<string> => {
    await ok(op, 'post', `/pilgrims/${pilgrimId}/account-links`, { email: traveler.email });
    const mail = ctx.mails.filter((m) => m.to === traveler.email.toLowerCase()).at(-1)!;
    return (await ok(traveler, 'post', '/travelers/me/links/accept', { token: tokenFromMail(mail.text) })).id;
  };
  const booking = (pilgrimIds: string[], extra: object = {}) => ok(w.opA, 'post', '/bookings', { packageId: pkg.id, pilgrimIds, ...extra });
  const invoice = async (body: object, issue = true, op = w.opA) => {
    const inv = await ok(op, 'post', '/finance/invoices', { issuedToName: 'Payer', subtotal: 500, notes: 'STAFF-ONLY-NOTE', ...body });
    if (issue) await ok(op, 'put', `/finance/invoices/${inv.id}/issue`);
    return inv;
  };
  const status = async (a: Actor, id: string) => (await call(a, 'get', `/travelers/me/invoices/${id}`)).status;
  const listed = async (a: Actor): Promise<string[]> => (await ok(a, 'get', '/travelers/me/invoices?limit=100')).items.map((i: any) => i.id);
  /** Both reads must agree for each traveler. */
  const sees = async (id: string) => ({
    A: [(await listed(w.travelerA)).includes(id), await status(w.travelerA, id)],
    B: [(await listed(w.travelerB)).includes(id), await status(w.travelerB, id)],
  });
  const YES = [true, 200];
  const NO = [false, 404];

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    await ctx.prisma.pilgrimAccountLink.deleteMany({ where: { userId: { in: [w.travelerA.id, w.travelerB.id] } } });
    pkg = await ok(w.opA, 'post', '/packages', { name: `Invoice package ${uniq()}`, type: 'UMRAH', priceAdult: 1000 });
    pA = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Amina', lastName: 'Rahman', passportNumber: `INV-${uniq()}` });
    pB = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Bilal', lastName: 'Hassan', passportNumber: `INV-${uniq()}` });
    pAatB = await ok(w.opB, 'post', '/pilgrims', { firstName: 'Amina', lastName: 'Rahman', passportNumber: `INV-${uniq()}` });
    linkA = await link(w.opA, pA.id, w.travelerA);
    await link(w.opA, pB.id, w.travelerB);
  });
  afterAll(async () => ctx?.close());

  it('the only traveler of a booking sees its invoice, with what is paid and still due, and no internal details', async () => {
    const b = await booking([pA.id]);
    const inv = await invoice({
      bookingId: b.id, counterpartyEmail: 'payer@people.test', issuedToAddress: { line1: 'PRIVATE-STREET' },
      lineItems: [{ description: 'Umrah package', qty: 1, unitPrice: 500 }],
    });
    await ok(w.opA, 'post', `/finance/invoices/${inv.id}/payments`, { amount: 200, method: 'cash', referenceNumber: 'CASHBOOK-77' });
    expect(await sees(inv.id)).toEqual({ A: YES, B: NO });

    const view = await ok(w.travelerA, 'get', `/travelers/me/invoices/${inv.id}`);
    expect(view).toMatchObject({
      invoiceRef: inv.invoiceRef, status: 'PARTIALLY_PAID', totalCents: 50000, paidCents: 20000, dueCents: 30000, currency: 'SAR',
      bookingRef: b.bookingRef, traveler: { name: 'Amina Rahman' }, organization: { name: 'fx-operator-a' },
      lineItems: [{ description: 'Umrah package', quantity: 1, unitPriceCents: 50000, totalCents: 50000 }],
    });
    const json = JSON.stringify([view, await ok(w.travelerA, 'get', '/travelers/me/invoices')]);
    for (const secret of ['STAFF-ONLY-NOTE', 'notes', 'PRIVATE-STREET', 'payer@people.test', 'CASHBOOK-77', 'createdBy', 'tenantId', 'pilgrimId', w.tenants.opA, w.opA.id, pA.id, b.id]) {
      expect(json, secret).not.toContain(secret);
    }
  });

  it('a draft, a cancelled draft and a void invoice are never shown', async () => {
    const draft = await invoice({ pilgrimId: pA.id }, false);
    expect(await sees(draft.id)).toEqual({ A: NO, B: NO });
    await ok(w.opA, 'put', `/finance/invoices/${draft.id}/issue`);
    expect((await sees(draft.id)).A).toEqual(YES);
    await ok(w.opA, 'put', `/finance/invoices/${draft.id}/status`, { status: 'DRAFT' });
    expect((await sees(draft.id)).A).toEqual(NO);
    await ok(w.opA, 'delete', `/finance/invoices/${draft.id}`);
    expect((await sees(draft.id)).A).toEqual(NO);
    const voided = await invoice({ pilgrimId: pA.id });
    await ok(w.opA, 'put', `/finance/invoices/${voided.id}/void`);
    expect((await sees(voided.id)).A).toEqual(NO);
  });

  it('a booking with several travelers shows its invoice to nobody until one is named, then to that one only', async () => {
    const b = await booking([pA.id, pB.id]);
    const inv = await invoice({ bookingId: b.id });
    expect(await sees(inv.id)).toEqual({ A: NO, B: NO });
    const before = await ok(w.opA, 'get', `/finance/invoices/${inv.id}/traveler`);
    expect(before).toMatchObject({ traveler: null, chosen: false, linked: false, visible: false });
    expect(before.choices.map((c: any) => c.id).sort()).toEqual([pA.id, pB.id].sort());

    await ok(w.opA, 'put', `/finance/invoices/${inv.id}`, { pilgrimId: pB.id });
    expect(await sees(inv.id)).toEqual({ A: NO, B: YES });
    expect(await ok(w.opA, 'get', `/finance/invoices/${inv.id}/traveler`)).toMatchObject({ traveler: { id: pB.id, name: 'Bilal Hassan' }, chosen: true, linked: true, visible: true });
    // Names no other traveler of the booking.
    expect(JSON.stringify(await ok(w.travelerB, 'get', `/travelers/me/invoices/${inv.id}`))).not.toContain('Amina');

    await ok(w.opA, 'put', `/finance/invoices/${inv.id}`, { pilgrimId: null });
    expect(await sees(inv.id)).toEqual({ A: NO, B: NO });
  });

  it('a booking made for more people than are listed, for an unknown number, or through a sub-agent shows nothing by itself', async () => {
    const group = await booking([pA.id], { paxAdult: 3 });
    const b = await booking([pA.id]);
    const [forGroup, inv] = [await invoice({ bookingId: group.id }), await invoice({ bookingId: b.id })];
    expect((await sees(forGroup.id)).A).toEqual(NO);
    expect((await sees(inv.id)).A).toEqual(YES);
    await ctx.prisma.booking.update({ where: { id: b.id }, data: { subAgentId: randomUUID() } });
    expect((await sees(inv.id)).A).toEqual(NO);
    await ctx.prisma.booking.update({ where: { id: b.id }, data: { subAgentId: null, travelerCount: null } });
    expect((await sees(inv.id)).A).toEqual(NO);
  });

  it('the traveler named on an invoice wins over the only traveler of its booking', async () => {
    const inv = await invoice({ bookingId: (await booking([pA.id])).id, pilgrimId: pB.id });
    expect(await sees(inv.id)).toEqual({ A: NO, B: YES });
    // B is not on that booking, so its reference stays out.
    expect((await ok(w.travelerB, 'get', `/travelers/me/invoices/${inv.id}`)).bookingRef).toBeNull();
  });

  it('supplier invoices, credit notes and invoices tied to nobody are not shown', async () => {
    for (const body of [{ type: 'VENDOR', pilgrimId: pA.id }, { type: 'CREDIT_NOTE', pilgrimId: pA.id }, { issuedToName: 'Amina Rahman', counterpartyEmail: w.travelerA.email }]) {
      const inv = await invoice(body);
      expect((await sees(inv.id)).A, JSON.stringify(body)).toEqual(NO);
    }
  });

  it('a record at another organization needs its own accepted invitation', async () => {
    const inv = await invoice({ pilgrimId: pAatB.id }, true, w.opB);
    expect((await sees(inv.id)).A).toEqual(NO);
    await link(w.opB, pAatB.id, w.travelerA);
    expect(await sees(inv.id)).toEqual({ A: YES, B: NO });
    expect((await ok(w.travelerA, 'get', `/travelers/me/invoices/${inv.id}`)).organization.name).toBe('fx-operator-b');
  });

  it('a guessed address gives the same answer whether or not the invoice exists, and nobody can use the page to change anything', async () => {
    const theirs = await invoice({ pilgrimId: pB.id });
    const [real, none] = [await call(w.travelerA, 'get', `/travelers/me/invoices/${theirs.id}`), await call(w.travelerA, 'get', `/travelers/me/invoices/${randomUUID()}`)];
    const answer = (r: any) => [r.status, r.body.error.code, r.body.error.message];
    expect(answer(real)).toEqual(answer(none));
    expect(real.status).toBe(404);
    expect(await status(w.travelerA, 'INV-1')).toBe(400);
    for (const a of [w.opA, w.opB, w.financeA ?? w.opA]) expect(await status(a, theirs.id)).toBe(404);
    expect((await ctx.http().get(api(`/travelers/me/invoices/${theirs.id}`))).status).toBe(401);
    for (const path of [`/finance/invoices/${theirs.id}`, `/finance/invoices/${theirs.id}/traveler`, '/finance/invoices']) expect((await call(w.travelerB, 'get', path)).status, path).toBe(403);
    expect((await call(w.travelerB, 'put', `/finance/invoices/${theirs.id}`, { pilgrimId: pA.id })).status).toBe(403);
    for (const method of ['put', 'post', 'delete'] as const) expect((await call(w.travelerB, method, `/travelers/me/invoices/${theirs.id}`, {})).status).toBe(404);
  });

  it('another organization cannot name its traveler on, or look into, this invoice', async () => {
    const inv = await invoice({ pilgrimId: pA.id });
    expect((await call(w.opB, 'get', `/finance/invoices/${inv.id}/traveler`)).status).toBe(404);
    expect((await call(w.opB, 'put', `/finance/invoices/${inv.id}`, { pilgrimId: pAatB.id })).status).toBe(404);
    expect((await call(w.opA, 'put', `/finance/invoices/${inv.id}`, { pilgrimId: pAatB.id })).status).toBe(404);
  });

  it('every invoice is reached exactly once when paging', async () => {
    const moment = new Date('2026-06-01T08:00:00Z');
    await ctx.prisma.invoice.createMany({
      data: Array.from({ length: 45 }, (_, i) => ({ tenantId: w.tenants.opA, invoiceRef: `PAGE-${uniq()}-${i}`, status: 'ISSUED' as const, type: 'CUSTOMER', issuedToName: 'Payer', pilgrimId: pB.id, subtotalCents: 1n, totalCents: 1n, currency: 'SAR', createdAt: moment })),
    });
    const ids: string[] = [];
    let total = 0;
    for (let page = 1; page <= 6; page++) {
      const res = await ok(w.travelerB, 'get', `/travelers/me/invoices?page=${page}&limit=10`);
      ids.push(...res.items.map((i: any) => i.id));
      total = res.total;
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(total);
    expect((await call(w.travelerB, 'get', '/travelers/me/invoices?limit=1000')).status).toBe(400);
  });

  it('ending the link, or suspending the organization, ends access on the next request', async () => {
    const inv = await invoice({ pilgrimId: pA.id });
    expect((await sees(inv.id)).A).toEqual(YES);
    await ctx.prisma.tenant.update({ where: { id: w.tenants.opA }, data: { status: 'SUSPENDED' } });
    try {
      expect((await sees(inv.id)).A).toEqual(NO);
    } finally {
      await ctx.prisma.tenant.update({ where: { id: w.tenants.opA }, data: { status: 'ACTIVE' } });
    }
    expect((await sees(inv.id)).A).toEqual(YES);
    await ok(w.travelerA, 'delete', `/travelers/me/links/${linkA}`);
    expect((await sees(inv.id)).A).toEqual(NO);
  });
});
