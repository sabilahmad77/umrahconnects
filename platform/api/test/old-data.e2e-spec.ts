import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { bearer, buildWorld, World } from './fixtures';
import { PHOTOS } from './photos';
import { AuditService } from '../src/modules/audit/audit.service';
import { auditLines, fileLines, parseOldDataArgs } from '../src/modules/legacy-data/old-data-cleanup.cli';
import { OldAuditRowsService } from '../src/modules/legacy-data/old-audit-rows.service';
import type { OldDataOptions } from '../src/modules/legacy-data/old-data-report';
import { OldFilesService } from '../src/modules/legacy-data/old-files.service';
import { CleanupRefusedError } from '../src/modules/storage/cleanup/orphan-cleanup.service';
import { StorageService } from '../src/modules/storage/storage.service';
import { PrismaService } from '../src/prisma/prisma.service';

/** The one-time clean-up of what older versions stored: reports first, can be stopped, and changes nothing twice. */
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(256, 7)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** Names as the first version gave them: 12 characters instead of 24, and the sender's extension. */
const oldName = (ext: string) => `${Date.now()}-${randomBytes(6).toString('hex')}${ext}`;

describe('clean-up of data from older versions', () => {
  let ctx: TestContext;
  let w: World;
  let storage: StorageService;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    storage = ctx.app.get(StorageService);
  });
  afterAll(async () => ctx?.close());

  const at = (key: string) => join(storage.localRoot, key);
  const audit = () => ctx.app.get(AuditService, { strict: false });
  const config = (env: Record<string, string> = {}) => ({ get: (key: string) => env[key] }) as unknown as ConfigService;
  /** With the API's restricted database login, as on a server. */
  const files = (opts: OldDataOptions = {}, prisma: unknown = ctx.app.get(PrismaService)) =>
    new OldFilesService(prisma as PrismaService, storage, audit(), config()).run(opts);
  /** The same database, except that the given calls are replaced. */
  const withCalls = (real: object, calls: Record<string, unknown>) =>
    new Proxy(real, { get: (target, key) => (key in calls ? calls[key as string] : (target as any)[key]) });
  const auditRows = (opts: OldDataOptions = {}, prisma: unknown = ctx.prisma) =>
    new OldAuditRowsService(prisma as PrismaService, audit(), config()).run(opts);

  function put(key: string, content: Buffer) {
    mkdirSync(dirname(at(key)), { recursive: true });
    writeFileSync(at(key), content);
    return key;
  }
  const picture = (content: Buffer, ext = '.jpg') => put(oldName(ext), content);
  const register = (name: string, content: Buffer) => ctx.prisma.mediaObject.create({
    data: {
      ownerUserId: w.opA.id, tenantId: w.tenants.opA, storageKey: `media/${name}`, url: `/uploads/${name}`, driver: 'local',
      mimeType: 'image/jpeg', sizeBytes: content.length, checksum: sha(content),
    },
  });
  async function oldDocument(content: Buffer | null = PDF, extra: { storageKey?: null } = {}) {
    const application = await ctx.prisma.visaApplication.create({
      data: { tenantId: w.tenants.opA, applicantName: 'Vera Traveler', visaType: 'UMRAH', regulatorySystem: 'MANUAL' },
    });
    const key = `visa-documents/${application.id}/${oldName('.pdf')}`;
    if (content) put(key, content);
    const url = `/uploads/${key}`;
    const doc = await ctx.prisma.visaDocument.create({
      data: { tenantId: w.tenants.opA, applicationId: application.id, name: 'Passport scan', type: 'PASSPORT', status: 'RECEIVED', url, version: 1 },
    });
    const version = await ctx.prisma.visaDocumentVersion.create({
      data: { documentId: doc.id, version: 1, url, storageKey: key, driver: 'local', mimeType: 'text/html', sizeBytes: 1, ...extra },
    });
    return { key, doc, version, applicationId: application.id };
  }
  const tree = () => (readdirSync(storage.localRoot, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort().map((f) => `${f} ${sha(readFileSync(f))}`);
  const documentRow = (id: string) => ctx.prisma.visaDocument.findUniqueOrThrow({ where: { id }, include: { versions: true } });

  it('reports without changing a file or a row', async () => {
    const photo = picture(PHOTOS.jpeg);
    await register(photo, PHOTOS.jpeg);
    const doc = await oldDocument();
    const [before, row] = [tree(), await documentRow(doc.doc.id)];
    const media = await ctx.prisma.mediaObject.findMany({ orderBy: { id: 'asc' } });
    const logged = await ctx.prisma.auditLog.count();

    const report = await files();
    expect(report.mode).toBe('report');
    expect(report.pictures.due).toContain(`media/${photo}`);
    expect(report.documents.due).toContain(doc.key);
    expect([report.pictures.cleaned, report.documents.moved]).toEqual([[], []]);
    expect(tree()).toEqual(before);
    expect(await documentRow(doc.doc.id)).toEqual(row);
    expect(await ctx.prisma.mediaObject.findMany({ orderBy: { id: 'asc' } })).toEqual(media);
    expect(await ctx.prisma.auditLog.count()).toBe(logged);
    expect(fileLines(report).join('\n')).toContain('none changed');
  });

  it('cleans pictures in place, leaves the rest alone, and finds nothing the second time', async () => {
    const names = [picture(PHOTOS.jpeg), picture(PHOTOS.progressive), picture(PHOTOS.png, '.png'), picture(PHOTOS.webp, '.webp')];
    // The first version went by the name: a PNG may be called .jpg.
    const misnamed = picture(PHOTOS.png);
    const row = await register(names[0], PHOTOS.jpeg);
    const damaged = picture(PHOTOS.jpeg.subarray(0, 220));
    const text = picture(Buffer.from('this is not a picture at all'), '.gif');

    const report = await files({ apply: true });
    expect(report.pictures.failed).toEqual([]);
    for (const name of [...names, misnamed]) {
      expect(report.pictures.cleaned).toContain(`media/${name}`);
      const now = readFileSync(at(name));
      for (const word of ['SecretCam', '2026:12:23', 'private']) expect(now.includes(word), `${name} ${word}`).toBe(false);
    }
    expect(report.pictures.damaged).toEqual([`media/${damaged}`]);
    expect(report.pictures.notPictures).toEqual([`media/${text}`]);
    expect(readFileSync(at(damaged)).equals(PHOTOS.jpeg.subarray(0, 220))).toBe(true);
    const clean = readFileSync(at(names[0]));
    expect(await ctx.prisma.mediaObject.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ checksum: sha(clean), sizeBytes: clean.length });
    const shown = await ctx.http().get(`/uploads/${names[0]}`);
    expect([shown.status, sha(shown.body)]).toEqual([200, sha(clean)]);

    const before = tree();
    const again = await files({ apply: true });
    expect([again.pictures.due, again.pictures.registerDue, again.documents.due]).toEqual([[], 0, []]);
    expect(tree()).toEqual(before);
  });

  it('moves visa documents out of the public folder, and they open again', async () => {
    const stored = await oldDocument();
    const withoutKey = await oldDocument(PDF, { storageKey: null });
    const lost = await oldDocument(null);
    const stray = put(`visa-documents/${randomUUID()}/${oldName('.pdf')}`, PDF);
    const link = () => ctx.http().get(api(`/documents/visa/${stored.doc.id}/url`)).set(bearer(w.opA));
    expect((await link()).status).toBe(404);

    const report = await files({ apply: true });
    expect(report.documents.failed).toEqual([]);
    expect(report.documents.moved.sort()).toEqual([stored.key, withoutKey.key].sort());
    expect(report.documents.missing).toEqual([lost.doc.id]);
    expect(report.documents.unreferenced).toEqual([stray]);
    for (const d of [stored, withoutKey]) {
      expect([existsSync(at(d.key)), readFileSync(at(`private/${d.key}`)).equals(PDF)]).toEqual([false, true]);
      expect(await documentRow(d.doc.id)).toMatchObject({
        url: `private:${d.key}`, mimeType: 'application/pdf',
        versions: [{ url: `private:${d.key}`, storageKey: d.key, mimeType: 'application/pdf', sizeBytes: PDF.length, checksum: sha(PDF) }],
      });
    }
    expect((await documentRow(lost.doc.id)).url).toBe(lost.doc.url);
    expect(existsSync(at(stray))).toBe(true);
    const opened = await link();
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  });

  it('gives a file only to the case it was uploaded for, not to a record that names its address', async () => {
    const [typed, owner] = [await oldDocument(null, { storageKey: null }), await oldDocument()];
    // The record that borrows the address comes first, so it is looked at first.
    const first = '00000000-0000-4000-8000-000000000001';
    await ctx.prisma.visaDocumentVersion.update({ where: { id: typed.version.id }, data: { id: first, url: owner.doc.url! } });
    const { documents } = await files({ apply: true });
    expect(documents.moved).toEqual([owner.key]);
    expect(documents.failed).toEqual([{ item: `document ${typed.doc.id}`, error: 'its address belongs to another case' }]);
    expect((await documentRow(owner.doc.id)).url).toBe(`private:${owner.key}`);
    expect((await documentRow(typed.doc.id)).versions[0]).toMatchObject({ url: owner.doc.url, storageKey: null });
    await ctx.prisma.visaDocument.delete({ where: { id: typed.doc.id } });
  });

  describe('stopped halfway, the next run finishes', () => {
    const stop = () => { throw new Error('stopped'); };

    it('between a picture and its record', async () => {
      const name = picture(PHOTOS.jpeg);
      const row = await register(name, PHOTOS.jpeg);
      const prisma = ctx.app.get(PrismaService);
      const stopped = await files({ apply: true }, withCalls(prisma, { mediaObject: withCalls(prisma.mediaObject, { updateMany: stop }) }));
      expect(stopped.pictures.failed.map((f) => f.item)).toContain(`media/${name}`);
      expect(readFileSync(at(name)).includes('SecretCam')).toBe(false);
      expect((await files()).pictures).toMatchObject({ due: [], registerDue: 1 });
      expect((await files({ apply: true })).pictures).toMatchObject({ registerCorrected: 1, failed: [] });
      expect((await ctx.prisma.mediaObject.findUniqueOrThrow({ where: { id: row.id } })).checksum).toBe(sha(readFileSync(at(name))));
    });

    it('between a picture and its replacement', async () => {
      const name = picture(PHOTOS.jpeg);
      writeFileSync(at(`.${name}.new`), PHOTOS.jpeg.subarray(0, 40));
      expect((await files({ apply: true })).pictures.cleaned).toEqual([`media/${name}`]);
      expect([existsSync(at(`.${name}.new`)), readFileSync(at(name)).includes('SecretCam')]).toEqual([false, false]);
    });

    it('between the private copy of a document and its record', async () => {
      const d = await oldDocument();
      const stopped = await files({ apply: true }, withCalls(ctx.app.get(PrismaService), { $transaction: stop }));
      expect(stopped.documents.failed).toHaveLength(1);
      expect([existsSync(at(d.key)), (await documentRow(d.doc.id)).url]).toEqual([true, d.doc.url]);
      expect((await files({ apply: true })).documents).toMatchObject({ moved: [d.key], failed: [] });
      expect([existsSync(at(d.key)), (await documentRow(d.doc.id)).url]).toEqual([false, `private:${d.key}`]);
    });

    it('between the record of a document and the removal of the public copy', async () => {
      const d = await oldDocument();
      await files({ apply: true });
      put(d.key, PDF);
      expect((await files()).documents.due).toEqual([d.key]);
      expect(existsSync(at(d.key))).toBe(true);
      expect((await files({ apply: true })).documents.moved).toEqual([d.key]);
      expect([existsSync(at(d.key)), existsSync(at(`private/${d.key}`))]).toEqual([false, true]);
    });
  });

  it('counts old web links and form defaults for a person, and never changes them', async () => {
    const traveler = await ctx.prisma.pilgrim.create({
      data: { tenantId: w.tenants.opB, firstNameEn: 'Old', lastNameEn: 'Form', gender: 'MALE', nationality: 'SA', dateOfBirth: new Date('1990-01-01') },
    });
    const link = await ctx.prisma.pilgrimDocument.create({
      data: { tenantId: w.tenants.opB, pilgrimId: traveler.id, type: 'PASSPORT', fileName: 'p.pdf', fileUrl: 'https://files.example/p.pdf', mimeType: 'application/pdf', fileSizeBytes: 1 },
    });
    const { review } = await files({ apply: true });
    const mine = review.filter((r) => r.tenantId === w.tenants.opB).map((r) => [r.what.split(' ').slice(0, 2).join(' '), r.count]);
    expect(mine).toEqual(expect.arrayContaining([['traveler document', 1], ['traveler with', 1]]));
    expect(await ctx.prisma.pilgrimDocument.findUniqueOrThrow({ where: { id: link.id } })).toEqual(link);
    expect(await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id: traveler.id } })).toEqual(traveler);
  });

  describe('audit rows', () => {
    const row = (resource: string, data: Partial<Prisma.AuditLogUncheckedCreateInput>) => ctx.prisma.auditLog.create({
      data: { action: 'UPDATE', namespace: 'visa', tenantId: w.tenants.opA, actorId: w.opA.id, resource, resourceId: randomUUID(), ...data },
    });
    const read = (id: string) => ctx.prisma.auditLog.findUniqueOrThrow({ where: { id } });

    it('lose the traveler details and keep who, what and when', async () => {
      const ticket = await row('visa_service_request', {
        beforeState: { id: 't', status: 'OPEN', requesterName: 'Vera', requesterEmail: 'vera@people.test' },
        afterState: { id: 't', status: 'CLOSED', requesterName: 'Vera T', requesterEmail: 'vera@people.test' },
        metadata: { ticketNumber: 'T-1' },
      });
      const doc = await row('visa_document', {
        afterState: { id: 'd', name: 'Passport of Vera', url: '/uploads/x', status: 'REJECTED', rejectionReason: 'blurred face' },
        metadata: { applicationId: 'a', decision: 'REJECTED', reason: 'blurred face', name: 'Passport of Vera' },
      });
      const link = await row('pilgrim_account_link', { metadata: { event: 'INVITED', pilgrimId: 'p', invitedEmail: 'vera@people.test' } });
      const recovery = await row('visa_document', { beforeState: [{ name: 'Passport of Vera' }], afterState: [], metadata: { applicationId: 'a', legacyDocumentsCleared: true } });
      const other = await row('tenant', { metadata: { reason: 'Vera asked' } });

      const planned = await auditRows();
      expect(planned).toMatchObject({ mode: 'report', cleaned: 0 });
      expect(planned.due).toBeGreaterThanOrEqual(3);
      expect(planned.recoveryCopies).toBeGreaterThanOrEqual(1);
      expect(await read(ticket.id)).toEqual(ticket);

      expect((await auditRows({ apply: true })).cleaned).toBe(planned.due);
      expect(await read(ticket.id)).toEqual({ ...ticket, beforeState: { id: 't', status: 'OPEN' }, afterState: { id: 't', status: 'CLOSED', changed: ['requesterName'] } });
      expect(await read(doc.id)).toEqual({ ...doc, afterState: { id: 'd', status: 'REJECTED' }, metadata: { applicationId: 'a', decision: 'REJECTED' } });
      expect(await read(link.id)).toEqual({ ...link, metadata: { event: 'INVITED', pilgrimId: 'p' } });
      expect(await read(recovery.id)).toEqual(recovery);
      expect(await read(other.id)).toEqual(other);
      expect(await auditRows({ apply: true })).toMatchObject({ due: 0, cleaned: 0 });
    });

    it('rows written by this version need no cleaning', async () => {
      const d = await oldDocument();
      const res = await ctx.http().post(api(`/compliance/visas/${d.applicationId}/documents`)).set(bearer(w.opA)).send({ name: 'Photo of Vera' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(await auditRows()).toMatchObject({ due: 0 });
    });

    it('stopped after some of many rows, the next run cleans the rest', async () => {
      await ctx.prisma.auditLog.createMany({
        data: Array.from({ length: 1200 }, (_, i) => ({
          action: 'UPDATE' as const, namespace: 'visa', resource: 'visa_document', resourceId: String(i), afterState: { id: String(i), name: `Traveler ${i}` },
        })),
      });
      let batches = 0;
      const stopping = withCalls(ctx.prisma, {
        $transaction: (work: Prisma.PrismaPromise<unknown>[]) => {
          if (++batches === 2) throw new Error('stopped');
          return ctx.prisma.$transaction(work);
        },
      });
      await expect(auditRows({ apply: true }, stopping)).rejects.toThrow('stopped');
      const left = (await auditRows()).due;
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(1200);
      expect((await auditRows({ apply: true })).cleaned).toBe(left);
      expect((await auditRows()).due).toBe(0);
    });

    it('cannot be changed with the login the API uses', async () => {
      const old = await row('visa_document', { afterState: { id: 'd', name: 'Passport of Vera' } });
      await expect(auditRows({ apply: true }, ctx.appPrisma)).rejects.toThrow(/permission denied/);
      expect(await read(old.id)).toEqual(old);
      await auditRows({ apply: true });
    });
  });

  it('refuses production without the flag, and unknown options', async () => {
    const service = new OldFilesService(ctx.app.get(PrismaService), storage, audit(), config({ NODE_ENV: 'production' }));
    await expect(service.run({ apply: true })).rejects.toThrow(CleanupRefusedError);
    expect(() => parseOldDataArgs(['--aply'])).toThrow(CleanupRefusedError);
    expect(parseOldDataArgs(['--', '--apply', '--audit-rows'])).toMatchObject({ apply: true, auditRows: true, allowProduction: false });
    expect(auditLines(await auditRows())[0]).toContain('report');
  });
});
