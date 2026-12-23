import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TravelerDocumentsService } from '../src/modules/pilgrims/traveler-documents.service';
import { StorageService } from '../src/modules/storage/storage.service';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { PHOTOS } from './photos';

/** Passport scans and other papers on a traveler record: private files, opened by short-lived links. */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(256, 0x20)]);

describe('traveler documents', () => {
  let ctx: TestContext;
  let w: World;
  let pilgrim: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());
  beforeEach(async () => {
    const res = await ctx.http().post(api('/pilgrims')).set(bearer(w.opA)).send({ firstName: 'Paper', lastName: uniq() });
    pilgrim = res.body.data.id;
  });

  const upload = (who: Actor, fields: Record<string, string> = {}, file = PDF, name = 'passport.pdf') =>
    ctx.http().post(api(`/pilgrims/${pilgrim}/documents`)).set(bearer(who)).field({ type: 'PASSPORT', ...fields }).attach('file', file, name);
  const url = (who: Actor, id: string) => ctx.http().get(api(`/documents/traveler/${id}/url`)).set(bearer(who));
  const listed = async () => (await ctx.http().get(api(`/pilgrims/${pilgrim}`)).set(bearer(w.opA))).body.data.documents;
  const row = (id: string) => ctx.prisma.pilgrimDocument.findUnique({ where: { id } });
  const linkRow = () => ctx.prisma.pilgrimDocument.create({
    data: { tenantId: w.tenants.opA, pilgrimId: pilgrim, type: 'PASSPORT', fileName: 'old.pdf', fileUrl: 'https://files.test/old.pdf', mimeType: 'application/pdf', fileSizeBytes: 0 },
  });
  const storage = () => ctx.app.get(StorageService);
  const onDisk = (key: string) => existsSync(join(storage().localRoot, 'private', key));
  const files = async () => {
    let n = 0;
    for await (const o of storage().listObjects()) if (o.storageKey.startsWith(`traveler-documents/${pilgrim}/`)) n++;
    return n;
  };
  const logged = (id: string) => ctx.prisma.auditLog.findMany({ where: { resource: 'traveler_document', resourceId: id }, orderBy: { occurredAt: 'asc' } });

  it('keeps an upload private and opens it through a signed link', async () => {
    const res = await upload(w.staffA, { expiresAt: '2030-01-31' }, PDF, 'جواز السفر.pdf');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const doc = res.body.data;
    expect(doc).toMatchObject({ type: 'PASSPORT', fileName: 'جواز السفر.pdf', mimeType: 'application/pdf', linked: false, fileUrl: null, version: 1 });
    const { storageKey } = (await row(doc.id))!;
    expect(onDisk(storageKey!)).toBe(true);
    for (const answer of [res.body, await listed()]) expect(JSON.stringify(answer)).not.toContain(storageKey);

    const link = (await url(w.staffA, doc.id)).body.data;
    const opened = await ctx.http().get(api(link.url.slice(link.url.indexOf('/documents/signed/'))));
    expect(opened.status).toBe(200);
    expect(opened.headers['content-type']).toContain('application/pdf');
  });

  it('refuses a web address, a disguised file, an empty type and a file that is too large', async () => {
    const link = await ctx.http().post(api(`/pilgrims/${pilgrim}/documents`)).set(bearer(w.opA))
      .send({ type: 'PASSPORT', fileUrl: 'https://files.test/p.pdf', fileName: 'p.pdf' });
    expect(link.status).toBe(400);
    expect((await upload(w.opA, { fileUrl: 'https://files.test/p.pdf' })).status).toBe(400);
    expect((await upload(w.opA, {}, Buffer.from('<html><script>1</script></html>'))).status).toBe(400);
    expect((await upload(w.opA, { type: 'NOPE' })).status).toBe(400);
    expect((await upload(w.opA, {}, Buffer.concat([PDF, Buffer.alloc(15 * 1024 * 1024)]))).status).toBe(413);
    expect([await listed(), await files()]).toEqual([[], 0]);
  });

  it('is closed to other roles and to other organizations', async () => {
    const doc = (await upload(w.opA)).body.data;
    for (const who of [w.financeA, w.travelerA]) {
      expect((await upload(who)).status).toBe(403);
      expect((await url(who, doc.id)).status).toBe(403);
    }
    expect((await upload(w.opB)).status).toBe(404);
    expect((await url(w.opB, doc.id)).status).toBe(404);
    expect((await ctx.http().delete(api(`/pilgrims/${pilgrim}/documents/${doc.id}`)).set(bearer(w.opB))).status).toBe(404);
    expect(await files()).toBe(1);
  });

  it('replaces a file, and removes the old one', async () => {
    const first = (await upload(w.opA)).body.data;
    const oldKey = (await row(first.id))!.storageKey!;
    const second = (await upload(w.opA, { replacesId: first.id }, PHOTOS.jpeg, 'scan.jpg')).body.data;
    expect(second).toMatchObject({ version: 2, mimeType: 'image/jpeg' });
    expect((await listed()).map((d: any) => d.id)).toEqual([second.id]);
    expect([onDisk(oldKey), await files()]).toEqual([false, 1]);
  });

  it('keeps an older web link visible and marked until a file replaces it', async () => {
    const old = await linkRow();
    expect(await listed()).toEqual([expect.objectContaining({ id: old.id, linked: true, fileUrl: 'https://files.test/old.pdf' })]);
    expect((await url(w.opA, old.id)).status).toBe(404);
    const doc = (await upload(w.opA, { replacesId: old.id })).body.data;
    expect(await listed()).toEqual([expect.objectContaining({ id: doc.id, linked: false, fileUrl: null })]);
  });

  it('cannot replace a document of another traveler', async () => {
    const doc = (await upload(w.opA)).body.data;
    const other = (await ctx.http().post(api('/pilgrims')).set(bearer(w.opA)).send({ firstName: 'Other', lastName: 'One' })).body.data.id;
    const res = await ctx.http().post(api(`/pilgrims/${other}/documents`)).set(bearer(w.opA)).field({ type: 'VISA', replacesId: doc.id }).attach('file', PDF, 'v.pdf');
    expect(res.status).toBe(404);
    expect(await row(doc.id)).not.toBeNull();
  });

  it('logs uploading, opening and deleting without names or addresses', async () => {
    const doc = (await upload(w.opA, {}, PDF, 'secret-name.pdf')).body.data;
    const { storageKey } = (await row(doc.id))!;
    await url(w.opA, doc.id);
    expect((await ctx.http().delete(api(`/pilgrims/${pilgrim}/documents/${doc.id}`)).set(bearer(w.opA))).status).toBe(200);
    expect([await row(doc.id), onDisk(storageKey!)]).toEqual([null, false]);
    const log = await logged(doc.id);
    expect(log.map((l) => l.action)).toEqual(['DOCUMENT_UPLOAD', 'DATA_ACCESS', 'DOCUMENT_DELETE']);
    expect(log.every((l) => l.actorId === w.opA.id && l.tenantId === w.tenants.opA)).toBe(true);
    expect(JSON.stringify(log)).not.toMatch(new RegExp(`secret-name|${storageKey}`));
  });

  it('closes the files of an archived traveler', async () => {
    const doc = (await upload(w.opA)).body.data;
    await ctx.http().delete(api(`/pilgrims/${pilgrim}`)).set(bearer(w.opA));
    expect((await url(w.opA, doc.id)).status).toBe(404);
    expect((await upload(w.opA)).status).toBe(404);
  });

  it('leaves no file behind when saving fails', async () => {
    const service = ctx.app.get(TravelerDocumentsService) as any;
    const real = service.prisma;
    service.prisma = new Proxy(real, {
      get: (target, key) => (key === '$transaction' ? async () => { throw new Error('database gone'); } : target[key]),
    });
    try {
      expect((await upload(w.opA)).status).toBe(500);
    } finally {
      service.prisma = real;
    }
    expect([await listed(), await files()]).toEqual([[], 0]);
  });
});
