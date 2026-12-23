import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * Changes to the verified details of an approved organization: reviewed before they take effect,
 * while the organization keeps working under the approved details.
 */
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(256)]);

describe('changes to verified organization details', () => {
  let ctx: TestContext;
  let w: World;
  let document: any;
  const call = (who: Actor, method: 'get' | 'put' | 'post' | 'delete', path: string, body?: object) => {
    const req = ctx.http()[method](api(path)).set(bearer(who));
    return body ? req.send(body) : req;
  };
  const ask = (body: object, who = w.opA) => call(who, 'post', '/tenants/me/changes', { documents: [document], ...body });
  const stored = () => ctx.prisma.tenant.findUniqueOrThrow({ where: { id: w.tenants.opA } });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    const upload = await ctx.http().post(api('/documents/kyc')).set(bearer(w.opA)).attach('file', PDF, 'new-licence.pdf');
    expect(upload.status).toBe(201);
    document = upload.body.data;
  });
  afterAll(async () => ctx?.close());

  beforeEach(async () => {
    await ctx.prisma.tenantKyc.deleteMany({ where: { tenantId: w.tenants.opA } });
    await ctx.prisma.tenant.update({
      where: { id: w.tenants.opA },
      data: {
        name: 'Approved Name', nameAr: null, country: 'SA', licenseNumber: 'LIC-1', licenseCountry: null,
        licenseExpiry: null, regulatorySystem: null, status: 'ACTIVE',
      },
    });
  });

  it('refuses a direct edit of verified details and stores contact details at once', async () => {
    for (const body of [
      { name: 'Someone Else' }, { licenseNumber: 'LIC-2' }, { licenseNumber: null }, { country: 'QA' }, { nameAr: 'اسم' },
      { licenseCountry: 'QA' }, { licenseExpiry: '2030-01-01' }, { regulatorySystem: 'NAHCON' },
      { email: 'new@op-a.test', name: 'Someone Else' },
    ]) {
      expect((await call(w.opA, 'put', '/tenants/me', body)).status, JSON.stringify(body)).toBe(409);
    }
    const before = await stored();
    expect(before).toMatchObject({ name: 'Approved Name', licenseNumber: 'LIC-1', country: 'SA' });

    const contact = await call(w.opA, 'put', '/tenants/me', {
      name: 'Approved Name', email: 'office@op-a.test', phone: '+966501234567', website: 'https://op-a.test',
    });
    expect(contact.status).toBe(200);
    expect(contact.body.data).toMatchObject({ email: 'office@op-a.test', phone: '+966501234567', website: 'https://op-a.test' });
    expect((await call(w.opA, 'put', '/tenants/me', { website: null, phone: null })).body.data).toMatchObject({ website: null, phone: null });
    for (const body of [{ email: null }, { email: 'x' }, { website: 'javascript:alert(1)' }, { phone: '050' }]) {
      expect((await call(w.opA, 'put', '/tenants/me', body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('keeps the approved details in use until the change is approved, then applies exactly that change', async () => {
    const asked = await ask({ name: ' New Name ', licenseNumber: 'LIC-2', licenseExpiry: '2030-05-01', country: 'sa' });
    expect(asked.status).toBe(201);
    expect(asked.body.data.requestedChanges).toEqual({
      name: { from: 'Approved Name', to: 'New Name' },
      licenseNumber: { from: 'LIC-1', to: 'LIC-2' },
      licenseExpiry: { from: null, to: '2030-05-01' },
    });
    const id = asked.body.data.id;

    // Nothing moved: same details in public, still active, still working.
    expect(await stored()).toMatchObject({ name: 'Approved Name', licenseNumber: 'LIC-1', status: 'ACTIVE' });
    const slug = (await stored()).slug;
    expect((await ctx.http().get(api(`/tenants/slug/${slug}`))).body.data.name).toBe('Approved Name');
    for (const path of ['/bookings', '/finance/payments', '/pilgrims']) {
      expect((await call(w.opA, 'get', path)).status, path).toBe(200);
    }

    const queue = (await call(w.superAdmin, 'get', '/admin/kyc?status=PENDING')).body.data as any[];
    expect(queue.find((k) => k.id === id).requestedChanges.name.to).toBe('New Name');
    const approved = await call(w.superAdmin, 'put', `/admin/kyc/${id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(approved.body.data.tenantStatus).toBe('ACTIVE');
    const after = await stored();
    expect(after).toMatchObject({ name: 'New Name', licenseNumber: 'LIC-2', country: 'SA', status: 'ACTIVE' });
    expect(after.licenseExpiry?.toISOString().slice(0, 10)).toBe('2030-05-01');
    expect((await call(w.opA, 'get', '/auth/me')).body.data.tenant.name).toBe('New Name');
    const notes = (await call(w.opA, 'get', '/notifications')).body.data;
    expect(JSON.stringify(notes)).toMatch(/new details were approved/);
    expect((await call(w.superAdmin, 'put', `/admin/kyc/${id}/approve`, {})).status).toBe(400);
  });

  it('a refused change leaves the organization active and unchanged, and another can be sent', async () => {
    const id = (await ask({ name: 'Refused Name' })).body.data.id;
    const refused = await call(w.superAdmin, 'put', `/admin/kyc/${id}/reject`, { reason: 'The document shows another name.' });
    expect(refused.status).toBe(200);
    expect(refused.body.data.tenantStatus).toBe('ACTIVE');
    expect(await stored()).toMatchObject({ name: 'Approved Name', status: 'ACTIVE' });
    const history = (await call(w.opA, 'get', '/tenants/me/kyc')).body.data;
    expect(history[0]).toMatchObject({ id, rejectionReason: 'The document shows another name.' });
    expect((await ask({ name: 'Refused Name' })).status).toBe(201);
  });

  it('holds one undecided change, which can be withdrawn but not after a decision', async () => {
    const both = await Promise.all([ask({ name: 'First' }), ask({ name: 'Second' })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const id = both.find((r) => r.status === 201)!.body.data.id;

    expect((await call(w.opB, 'delete', `/tenants/me/changes/${id}`)).status).toBe(404);
    expect((await call(w.opA, 'delete', `/tenants/me/changes/${id}`)).status).toBe(200);
    expect((await call(w.superAdmin, 'put', `/admin/kyc/${id}/approve`, {})).status).toBe(404);

    const next = (await ask({ name: 'Third' })).body.data.id;
    const [decision, withdrawal] = await Promise.all([
      call(w.superAdmin, 'put', `/admin/kyc/${next}/approve`, {}),
      call(w.opA, 'delete', `/tenants/me/changes/${next}`),
    ]);
    // Whichever came first counts: approved and stored, or withdrawn and unchanged.
    expect([decision.status, withdrawal.status].filter((s) => s === 200)).toHaveLength(1);
    expect((await stored()).name).toBe(decision.status === 200 ? 'Third' : 'Approved Name');
    expect((await call(w.opA, 'delete', `/tenants/me/changes/${next}`)).status).toBe(404);
  });

  it('needs a real change, an own document and an administrator', async () => {
    expect((await ask({ name: 'Approved Name', licenseNumber: ' LIC-1 ', country: 'sa' })).status).toBe(400);
    expect((await ask({ name: 'No Papers', documents: [] })).status).toBe(400);
    const foreign = { ...document, storageKey: document.storageKey.replace(w.tenants.opA, w.tenants.opB) };
    expect((await ask({ name: 'Other Papers', documents: [foreign] })).status).toBe(403);
    for (const body of [
      { name: null }, { name: '  ' }, { country: null }, { name: 'x'.repeat(256) }, { licenseNumber: 'x'.repeat(101) },
      { licenseExpiry: '2030-02-31' }, { licenseExpiry: 'soon' }, { regulatorySystem: 'NONE' }, { status: 'ACTIVE' }, { email: 'a@b.test' },
    ]) {
      expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    }
    for (const who of [w.staffA, w.financeA, w.travelerA]) expect((await ask({ name: 'Not Mine' }, who)).status).toBe(403);
    expect(await ctx.prisma.tenantKyc.count({ where: { tenantId: w.tenants.opA } })).toBe(0);
  });

  it('details under a first review cannot change beneath the reviewer; before that they can', async () => {
    const set = (status: any) => ctx.prisma.tenant.update({ where: { id: w.tenants.opA }, data: { status } });
    await set('KYC_SUBMITTED');
    expect((await call(w.opA, 'put', '/tenants/me', { name: 'Swapped' })).status).toBe(409);
    expect((await ask({ name: 'Swapped' })).status).toBeGreaterThanOrEqual(400);
    expect((await call(w.opA, 'put', '/tenants/me', { phone: '+966501234568' })).status).toBe(200);
    await set('KYC_REJECTED');
    const edited = await call(w.opA, 'put', '/tenants/me', { name: 'Corrected', licenseExpiry: '2031-01-01' });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ name: 'Corrected', status: 'KYC_REJECTED' });
  });

  it('approving a change does not lift a suspension', async () => {
    const id = (await ask({ name: 'While Suspended' })).body.data.id;
    await ctx.prisma.tenant.update({ where: { id: w.tenants.opA }, data: { status: 'SUSPENDED' } });
    expect((await call(w.superAdmin, 'put', `/admin/kyc/${id}/approve`, {})).status).toBe(200);
    expect(await stored()).toMatchObject({ name: 'While Suspended', status: 'SUSPENDED' });
  });
});
