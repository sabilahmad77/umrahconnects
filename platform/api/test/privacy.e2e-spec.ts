import { Prisma } from '@prisma/client';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { PHOTOS } from './photos';
import { StorageService } from '../src/modules/storage/storage.service';

/** What is kept about a person, who can open it, and what is left after it is deleted. */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(256)]);

describe('personal data', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());

  type Method = 'get' | 'patch' | 'put' | 'post' | 'delete';
  const call = (who: { token: string } | string, method: Method, path: string, body?: object) => {
    const req = ctx.http()[method](api(path)).set('Authorization', `Bearer ${typeof who === 'string' ? who : who.token}`);
    return body ? req.send(body) : req;
  };
  async function ok(who: { token: string } | string, method: Method, path: string, body?: object) {
    const res = await call(who, method, path, body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body.data;
  }
  const storage = () => ctx.app.get(StorageService);
  const privateFile = (key: string) => join(storage().localRoot, 'private', key);
  const filesIn = async (folder: string) => {
    const keys: string[] = [];
    for await (const o of storage().listObjects()) if (o.visibility === 'private' && o.storageKey.startsWith(`${folder}/`)) keys.push(o.storageKey);
    return keys;
  };

  /** Every table column that still holds one of the words, as "schema.table.column". */
  async function placesHolding(words: string[]): Promise<string[]> {
    const columns = await ctx.prisma.$queryRaw<{ s: string; t: string; c: string }[]>`
      SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS c
        FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE t.table_type = 'BASE TABLE' AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
         AND (c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY'))`;
    const found: string[] = [];
    for (const { s, t, c } of columns) {
      // Table and column names cannot be parameters; these come from the database's own catalog.
      const [table, column] = [Prisma.raw(`"${s}"."${t}"`), Prisma.raw(`"${c}"`)];
      const [{ n }] = await ctx.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${table}
         WHERE lower(${column}::text) LIKE ANY (${words.map((word) => `%${word.toLowerCase()}%`)}::text[])`;
      if (n) found.push(`${s}.${t}.${c}`);
    }
    return found.sort();
  }

  describe('files', () => {
    it('a public photo is stored without camera, place, date or comments', async () => {
      const res = await ctx.http().post(api('/uploads')).set(bearer(w.travelerA)).attach('file', PHOTOS.jpeg, 'me.jpg');
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const file = await ctx.http().get(new URL(res.body.data.url, 'http://localhost').pathname).buffer(true)
        .parse((r, cb) => { const parts: Buffer[] = []; r.on('data', (d) => parts.push(d)); r.on('end', () => cb(null, Buffer.concat(parts))); });
      expect(file.status).toBe(200);
      const body = file.body as Buffer;
      expect(body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      for (const word of ['SecretCam', 'private', '2026:12:23']) expect(body.includes(word)).toBe(false);
    });

    it('a visa document opens only through a link given to its own organization, and not after removal', async () => {
      const visa = await ok(w.visaA, 'post', '/compliance/visas', { applicantName: 'File Holder' });
      const doc = await ok(w.visaA, 'post', `/compliance/visas/${visa.id}/documents`, { name: 'Passport', type: 'PASSPORT' });
      const up = await ctx.http().post(api(`/compliance/visas/${visa.id}/documents/${doc.id}/versions`)).set(bearer(w.visaA)).attach('file', PDF, 'p.pdf');
      expect(up.status).toBe(201);
      const [key] = await filesIn(`visa-documents/${visa.id}`);
      expect(existsSync(privateFile(key))).toBe(true);

      for (const path of [`/uploads/private/${key}`, `/uploads/${key}`, `/uploads/..%2fprivate/${key}`, `/private/${key}`]) {
        expect((await ctx.http().get(path)).status, path).toBeGreaterThanOrEqual(400);
      }
      expect((await ctx.http().get(api(`/documents/visa/${doc.id}/url`))).status).toBe(401);
      for (const other of [w.visaB, w.opA, w.travelerA, w.hotelA, w.superAdmin]) {
        expect((await call(other, 'get', `/documents/visa/${doc.id}/url`)).status, other.email).toBeGreaterThanOrEqual(403);
      }
      const { url } = await ok(w.visaA, 'get', `/documents/visa/${doc.id}/url`);
      const link = `${api('/documents/signed')}/${url.split("/").pop()}`;
      expect((await ctx.http().get(link)).status).toBe(200);
      expect((await ctx.http().get(`${link.slice(0, -3)}abc`)).status).toBeGreaterThanOrEqual(400);

      await ok(w.visaA, 'delete', `/compliance/visas/${visa.id}/documents/${doc.id}`);
      expect(existsSync(privateFile(key))).toBe(false);
      expect((await ctx.http().get(link)).status).toBeGreaterThanOrEqual(400);
    });

    it('withdrawing an organization change removes its files, not those another submission shows', async () => {
      await ctx.prisma.tenantKyc.deleteMany({ where: { tenantId: w.tenants.opB } });
      const upload = async () => (await ctx.http().post(api('/documents/kyc')).set(bearer(w.opB)).attach('file', PDF, 'licence.pdf')).body.data;
      const [only, shared] = [await upload(), await upload()];
      await ctx.prisma.tenantKyc.create({ data: { tenantId: w.tenants.opB, registrySource: 'MANUAL', documents: [shared], verifiedAt: new Date() } });
      const change = await ok(w.opB, 'post', '/tenants/me/changes', { name: `Renamed ${uniq()}`, documents: [only, shared] });
      await ok(w.opB, 'delete', `/tenants/me/changes/${change.id}`);
      expect(existsSync(privateFile(only.storageKey))).toBe(false);
      expect(existsSync(privateFile(shared.storageKey))).toBe(true);
      await ctx.prisma.tenantKyc.deleteMany({ where: { tenantId: w.tenants.opB } });
    });

    it('clears one folder only', async () => {
      const put = (prefix: string) => storage().put({ buffer: PDF, originalName: 'x.pdf', prefix });
      const id = uniq();
      const [a, b, c] = [await put(`kyc/${id}`), await put(`kyc/${id}`), await put(`kyc/${id}x`)];
      expect(await storage().removePrivateFolder(`kyc/${id}`)).toEqual({ removed: 2, failed: 0 });
      expect([a, b, c].map((f) => existsSync(privateFile(f.storageKey)))).toEqual([false, false, true]);
      expect(await storage().removePrivateFolder(`kyc/${id}`)).toEqual({ removed: 0, failed: 0 });
    });
  });

  it('the audit log says what changed on a visa request, not what it says', async () => {
    const mark = `quiet${uniq()}`;
    const ticket = await ok(w.visaA, 'post', '/visa-requests', {
      subject: `Passport of ${mark}`, description: mark, requesterName: mark, requesterEmail: `${mark}@people.test`,
    });
    await ok(w.visaA, 'patch', `/visa-requests/${ticket.id}`, { description: `${mark} changed`, priority: 'HIGH' });
    const rows = await ctx.prisma.auditLog.findMany({ where: { resource: 'visa_service_request', resourceId: ticket.id }, orderBy: { occurredAt: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(mark);
    expect(rows[1].beforeState).toMatchObject({ priority: ticket.priority });
    expect(rows[1].afterState).toMatchObject({ priority: 'HIGH', changed: ['description'] });
  });

  it('platform administrators do not see content that older audit rows still hold', async () => {
    const mark = `older${uniq()}`;
    await ctx.prisma.auditLog.create({
      data: {
        tenantId: w.tenants.visaA, actorId: w.visaA.id, action: 'UPDATE', namespace: 'visa', resource: 'visa_document', resourceId: w.visaA.id,
        beforeState: [{ name: mark }], afterState: { status: 'RECEIVED', name: mark, url: mark }, metadata: { name: mark, version: 2 },
      },
    });
    const { items } = await ok(w.superAdmin, 'get', `/admin/audit-logs?resource=visa_document&actorId=${w.visaA.id}&limit=5`);
    expect(JSON.stringify(items)).not.toContain(mark);
    expect(items[0]).toMatchObject({ beforeState: { documents: 1 }, afterState: { status: 'RECEIVED' }, metadata: { version: 2 } });
  });

  describe('traveler records', () => {
    async function record(mark: string) {
      return ok(w.opA, 'post', '/pilgrims', {
        firstName: `F${mark}`, lastName: `L${mark}`, firstNameAr: `A${mark}`, lastNameAr: `R${mark}`, email: `${mark}@people.test`,
        phone: `+${mark}`, address: `Street ${mark}`, passportNumber: `P${mark}`, passportExpiry: '2030-01-01', dateOfBirth: '1980-02-03',
        nationality: 'PK', gender: 'FEMALE', notes: `Diabetic ${mark}`, tags: [mark],
      });
    }

    it('only roles with the export permission download the whole list', async () => {
      expect((await call(w.opA, 'get', '/pilgrims/export')).status).toBe(200);
      expect((await call(w.staffA, 'get', '/pilgrims/export')).status).toBe(403);
      expect((await call(w.travelerA, 'get', '/pilgrims/export')).status).toBe(403);
    });

    it('an archived record can be listed and brought back, by its own organization', async () => {
      const mark = uniq();
      const p = await record(mark);
      expect((await call(w.opA, 'post', `/pilgrims/${p.id}/restore`)).status).toBe(404);
      expect((await call(w.opA, 'delete', `/pilgrims/${p.id}/permanent`)).status).toBe(404);
      await ok(w.opA, 'delete', `/pilgrims/${p.id}`);
      const listed = async (who: Actor, archived: string) => (await ok(who, 'get', `/pilgrims?search=${mark}&archived=${archived}`)).total;
      expect([await listed(w.opA, 'true'), await listed(w.opA, 'false'), await listed(w.opB, 'true')]).toEqual([1, 0, 0]);
      expect((await call(w.staffA, 'post', `/pilgrims/${p.id}/restore`)).status).toBe(403);
      for (const [method, path] of [['post', 'restore'], ['delete', 'permanent']] as const) {
        expect((await call(w.opB, method, `/pilgrims/${p.id}/${path}`)).status).toBe(404);
      }
      await ok(w.opA, 'post', `/pilgrims/${p.id}/restore`);
      expect(await listed(w.opA, 'false')).toBe(1);
    });

    it('permanent deletion waits for open work, then leaves nothing about the person', async () => {
      const mark = `gone${uniq()}`;
      const p = await record(mark);
      const other = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Stays', lastName: 'Here', mahramId: p.id });
      expect((await ctx.http().post(api(`/pilgrims/${p.id}/documents`)).set(bearer(w.opA)).field('type', 'PASSPORT').attach('file', PDF, `${mark}.pdf`)).status).toBe(201);
      // An older entry that is only a web link goes too.
      await ctx.prisma.pilgrimDocument.create({ data: { tenantId: w.tenants.opA, pilgrimId: p.id, type: 'VISA', fileName: mark, fileUrl: `https://files.example.test/${mark}`, mimeType: 'application/pdf', fileSizeBytes: 0 } });
      await ok(w.opA, 'post', `/pilgrims/${p.id}/account-links`, {});
      const visa = await ok(w.opA, 'post', '/compliance/visas', { pilgrimId: p.id, notes: mark });
      const doc = await ok(w.opA, 'post', `/compliance/visas/${visa.id}/documents`, { name: `Passport ${mark}`, type: 'PASSPORT', notes: mark });
      expect((await ctx.http().post(api(`/compliance/visas/${visa.id}/documents/${doc.id}/versions`)).set(bearer(w.opA)).attach('file', PDF, `${mark}.pdf`)).status).toBe(201);
      const ticket = await ok(w.opA, 'post', '/visa-requests', {
        subject: mark, description: mark, requesterName: mark, requesterEmail: `${mark}@people.test`, pilgrimId: p.id, assigneeId: w.staffA.id,
      });
      await ok(w.opA, 'post', `/visa-requests/${ticket.id}/notes`, { body: mark });
      const group = await ctx.prisma.tripGroup.findFirst({ where: { tenantId: w.tenants.opA } });
      const incident = group && await ctx.prisma.incident.create({
        data: { tenantId: w.tenants.opA, groupId: group.id, pilgrimId: p.id, type: 'MEDICAL', severity: 'LOW', description: mark },
      });

      await ok(w.opA, 'delete', `/pilgrims/${p.id}`);
      const refused = await call(w.opA, 'delete', `/pilgrims/${p.id}/permanent`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/1 visa application, 1 visa request/);
      // A refusal changes nothing.
      expect((await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id: p.id } })).passportNumber).toBe(`P${mark}`);

      await ok(w.opA, 'put', `/visa-requests/${ticket.id}/resolve`, { resolution: `Done ${mark}` });
      await ctx.prisma.visaApplication.update({ where: { id: visa.id }, data: { status: 'CANCELLED' } });
      expect((await call(w.staffA, 'delete', `/pilgrims/${p.id}/permanent`)).status).toBe(403);
      expect(await filesIn(`visa-documents/${visa.id}`)).toHaveLength(1);
      expect(await filesIn(`traveler-documents/${p.id}`)).toHaveLength(1);
      expect(await ok(w.opA, 'delete', `/pilgrims/${p.id}/permanent`)).toMatchObject({ visaCases: 1, visaRequests: 1, filesRemoved: 2 });

      expect(await filesIn(`visa-documents/${visa.id}`)).toEqual([]);
      expect(await filesIn(`traveler-documents/${p.id}`)).toEqual([]);
      expect(await placesHolding([mark])).toEqual([]);
      const left = await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id: p.id } });
      expect(left).toMatchObject({ firstNameEn: 'Deleted', lastNameEn: 'traveler', dateOfBirth: null, nationality: null, gender: null });
      expect((await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id: other.id } })).mahramId).toBeNull();
      if (incident) expect((await ctx.prisma.incident.findUniqueOrThrow({ where: { id: incident.id } })).type).toBe('MEDICAL');
      expect((await call(w.opA, 'post', `/pilgrims/${p.id}/restore`)).status).toBe(404);
      expect((await call(w.opA, 'delete', `/pilgrims/${p.id}/permanent`)).status).toBe(404);
    });

    it('a stored file that cannot be deleted keeps the record, so it can be tried again', async () => {
      const mark = uniq();
      const p = await record(mark);
      const visa = await ok(w.opA, 'post', '/compliance/visas', { pilgrimId: p.id });
      await ctx.prisma.visaApplication.update({ where: { id: visa.id }, data: { status: 'CANCELLED' } });
      await ok(w.opA, 'delete', `/pilgrims/${p.id}`);
      const real = storage().removePrivateFolder;
      storage().removePrivateFolder = async () => ({ removed: 0, failed: 1 });
      try {
        expect((await call(w.opA, 'delete', `/pilgrims/${p.id}/permanent`)).status).toBe(503);
      } finally {
        storage().removePrivateFolder = real;
      }
      expect((await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id: p.id } })).erasedAt).toBeNull();
      await ok(w.opA, 'delete', `/pilgrims/${p.id}/permanent`);
    });
  });

  it('after an account is deleted, its name, contact details and device are gone; the security log keeps the email', async () => {
    const mark = `mark${uniq()}`;
    const email = `${mark}@people.test`;
    const phone = `+9665${Date.now().toString().slice(-8)}`;
    ctx.mails.length = 0;
    const device = { 'User-Agent': `Phone ${mark}` };
    expect((await ctx.http().post(api('/auth/register')).set(device).send({
      email, password: 'Delete-Me-2026', firstName: `Na${mark}`, lastName: `Fa${mark}`, phone, acceptTerms: true,
    })).status).toBe(201);
    await ctx.http().post(api('/auth/verify-email/confirm')).send({ token: tokenFromMail(ctx.mails.find((m) => m.to === email)!.text) });
    const session = (await ctx.http().post(api('/auth/login')).set(device).send({ email, password: 'Delete-Me-2026' })).body.data;
    const me = session.accessToken as string;
    const { id } = await ctx.prisma.user.findFirstOrThrow({ where: { email } });

    // Leaves a trace in every place where the app copies a name.
    await ok(me, 'put', '/social/accounts/me', { headline: `Headline ${mark}`, bio: `Bio ${mark}`, city: mark });
    await ok(w.travelerB, 'get', '/social/accounts/me');
    const post = await ok(w.travelerB, 'post', '/social/posts', { type: 'UPDATE', content: `Hello ${uniq()}` });
    await ok(me, 'post', `/social/posts/${post.id}/comments`, { content: 'Nice' });
    await call(me, 'post', `/social/posts/${post.id}/like`);
    const conversation = await ok(me, 'post', '/social/conversations/open', { recipientUserId: w.travelerB.id });
    await ok(me, 'post', `/social/conversations/${conversation.id}/messages`, { body: 'Salam' });
    const listing = await ok(w.transportB, 'post', '/marketplace/listings', { title: `Coach ${uniq()}`, category: 'transport_service', priceFrom: 90 });
    await ok(me, 'post', `/marketplace/listings/${listing.id}/bookings`, { partySize: 2, customerName: `Na${mark}` });
    await ok(me, 'post', `/marketplace/listings/${listing.id}/inquiries`, { message: 'Is it free?', email });

    // A traveler record held by an operator, linked to this account.
    const traveler = await ok(w.opA, 'post', '/pilgrims', { firstName: 'Held', lastName: 'Record', email });
    ctx.mails.length = 0;
    await ok(w.opA, 'post', `/pilgrims/${traveler.id}/account-links`, {});
    await ok(me, 'post', '/travelers/me/links/accept', { token: tokenFromMail(ctx.mails.find((m) => m.to === email)!.text) });

    const notices = () => ctx.prisma.notification.findMany({ where: { actorId: id }, orderBy: { createdAt: 'asc' } });
    const before = await notices();
    expect(before.length).toBeGreaterThanOrEqual(3);
    expect((await placesHolding([mark, phone])).length).toBeGreaterThan(8);

    expect((await call(me, 'delete', '/auth/me', { password: 'Delete-Me-2026' })).status).toBe(204);

    expect(await placesHolding([mark, phone])).toEqual([
      // Sign-ins and security events are kept; see the privacy page.
      'audit.audit_logs.actor_email',
      // The operator's own record of its traveler.
      'plugin_crm.pilgrims.email',
    ]);
    const after = await notices();
    expect(after).toHaveLength(before.length);
    expect(after.some((n) => n.title.startsWith('Deleted user ') || n.title.endsWith(' Deleted user'))).toBe(true);
    const link = await ctx.prisma.pilgrimAccountLink.findFirstOrThrow({ where: { pilgrimId: traveler.id } });
    expect(link).toMatchObject({ status: 'UNLINKED', tokenHash: null });
    expect(link.unlinkedAt).toBeInstanceOf(Date);
    const sessions = await ctx.prisma.refreshToken.findMany({ where: { userId: id } });
    expect(sessions.length).toBeGreaterThan(0);
    for (const s of sessions) expect(s).toMatchObject({ userAgent: null, ipAddress: null });
  });
});
