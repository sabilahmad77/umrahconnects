import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { existsSync } from 'fs';
import { readdir, readFile, unlink } from 'fs/promises';
import { join } from 'path';
import { SystemScoped } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { assertMayRun } from '../storage/cleanup/orphan-cleanup.service';
import { sniffFile } from '../storage/file-sniff';
import { stripImageMetadata, UnreadableImageError } from '../storage/image-metadata';
import { IMAGE_TYPES, StorageDriver, StorageService, StoredObjectInfo } from '../storage/storage.service';
import type { DocumentsReport, OldDataOptions, OldFilesReport, PicturesReport, ReviewCount } from './old-data-report';

const OLD_URL = '/uploads/';
const OLD_FOLDER = 'visa-documents';
/** `visa-documents/<application>/<file>`: the only folder older versions wrote documents to. */
const OLD_KEY = /^visa-documents\/[A-Za-z0-9_-]+\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PAGE = 200;

const message = (err: unknown) => (err as Error).message;

/**
 * One-time clean-up of files stored by older versions:
 *  - public pictures lose the hidden details new uploads lose on arrival;
 *  - visa documents that lay in the public folder move to private storage.
 *
 * Each file is finished before the next one starts, and what is left to do is read from the files
 * and records themselves. A run can be stopped at any point; the next run carries on.
 */
@Injectable()
export class OldFilesService {
  private readonly logger = new Logger(OldFilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  @SystemScoped('jobs.maintenance')
  async run(opts: OldDataOptions = {}): Promise<OldFilesReport> {
    assertMayRun({ NODE_ENV: this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV }, opts);
    const apply = opts.apply === true;
    const report: OldFilesReport = {
      mode: apply ? 'apply' : 'report',
      driver: this.storage.driver,
      documents: await this.documents(apply),
      pictures: await this.pictures(apply),
      review: await this.review(),
    };
    const { documents, pictures } = report;
    if (documents.moved.length || pictures.cleaned.length || pictures.registerCorrected) {
      await this.audit.log({
        actorEmail: 'system:old-data-cleanup', action: 'UPDATE', namespace: 'storage', resource: 'old_files',
        metadata: {
          job: 'old-data-cleanup', picturesCleaned: pictures.cleaned.length, documentsMoved: documents.moved.length,
          failed: pictures.failed.length + documents.failed.length,
        },
      });
    }
    this.logger.log(`${report.mode}: pictures ${pictures.due.length}, documents ${documents.due.length}`);
    return report;
  }

  // ── Pictures ─────────────────────────────────────────────────────────────

  private async *publicPictures(): AsyncGenerator<StoredObjectInfo> {
    yield* this.storage.listLocalMedia();
    if (this.storage.driver === 'local') return;
    for await (const o of this.storage.listObjects()) {
      if (o.visibility !== 'public') return; // public objects come first
      yield o;
    }
  }

  private async pictures(apply: boolean): Promise<PicturesReport> {
    const out: PicturesReport = {
      checked: 0, due: [], cleaned: [], registerDue: 0, registerCorrected: 0, damaged: [], notPictures: [], failed: [],
    };
    // Listed first: a replaced file must not turn up in the listing a second time.
    const files: Pick<StoredObjectInfo, 'storageKey' | 'driver'>[] = [];
    for await (const { storageKey, driver } of this.publicPictures()) files.push({ storageKey, driver });
    for (const { storageKey, driver } of files) {
      try {
        await this.picture(storageKey, driver, apply, out);
      } catch (err) {
        out.failed.push({ item: storageKey, error: message(err) });
      }
    }
    return out;
  }

  private async picture(storageKey: string, driver: StorageDriver, apply: boolean, out: PicturesReport) {
    const old = await this.storage.readPublicMedia(storageKey, driver);
    out.checked++;
    const type = sniffFile(old);
    if (!type || !IMAGE_TYPES.includes(type.type)) {
      out.notPictures.push(storageKey);
      return;
    }
    let clean: Buffer;
    try {
      clean = stripImageMetadata(old, type.type);
    } catch (err) {
      if (!(err instanceof UnreadableImageError)) throw err;
      out.damaged.push(storageKey);
      return;
    }
    const changed = !clean.equals(old);
    if (changed) {
      out.due.push(storageKey);
      if (!apply) return;
      await this.storage.replacePublicMedia(storageKey, clean, type.mime, driver);
      out.cleaned.push(storageKey);
    }
    // Also when nothing changed: an earlier run may have stopped between the file and its record.
    const checksum = createHash('sha256').update(clean).digest('hex');
    const stale = { storageKey, driver, NOT: { checksum, sizeBytes: clean.length } };
    if (!apply) {
      out.registerDue += await this.prisma.mediaObject.count({ where: stale });
      return;
    }
    const { count } = await this.prisma.mediaObject.updateMany({ where: stale, data: { checksum, sizeBytes: clean.length } });
    if (!changed) {
      out.registerDue += count;
      out.registerCorrected += count;
    }
  }

  // ── Visa documents in the old public folder ──────────────────────────────

  private oldPath(key: string) {
    return join(this.storage.localRoot, key);
  }

  private async documents(apply: boolean): Promise<DocumentsReport> {
    const out: DocumentsReport = { due: [], moved: [], missing: [], unreferenced: [], failed: [] };
    let after: string | undefined;
    for (;;) {
      const page = await this.prisma.visaDocumentVersion.findMany({
        where: { url: { startsWith: `${OLD_URL}${OLD_FOLDER}/` }, ...(after && { id: { gt: after } }) },
        orderBy: { id: 'asc' }, take: PAGE,
        select: { id: true, documentId: true, url: true, storageKey: true, mimeType: true, document: { select: { applicationId: true } } },
      });
      if (!page.length) break;
      after = page[page.length - 1].id;
      for (const version of page) {
        try {
          await this.document(version, apply, out);
        } catch (err) {
          out.failed.push({ item: `document ${version.documentId}`, error: message(err) });
        }
      }
    }
    await this.leftovers(apply, out);
    return out;
  }

  private async document(
    v: { id: string; documentId: string; url: string; storageKey: string | null; mimeType: string | null; document: { applicationId: string } },
    apply: boolean,
    out: DocumentsReport,
  ) {
    const key = v.storageKey ?? v.url.slice(OLD_URL.length);
    if (!OLD_KEY.test(key)) throw new Error('its address is not one an older version wrote');
    // Older versions let people type the address. A file belongs to the case whose folder it is in.
    if (key.split('/')[1] !== v.document.applicationId) throw new Error('its address belongs to another case');
    if (!existsSync(this.oldPath(key))) {
      out.missing.push(v.documentId);
      return;
    }
    out.due.push(key);
    if (!apply) return;
    const file = await readFile(this.oldPath(key));
    // The old version went by the file name; the type offered on download comes from the content.
    const mimeType = sniffFile(file)?.mime ?? 'application/octet-stream';
    const { checksum } = await this.storage.putPrivateAt(key, file, mimeType);
    const url = `private:${key}`;
    await this.prisma.$transaction([
      this.prisma.visaDocumentVersion.update({
        where: { id: v.id }, data: { url, storageKey: key, driver: this.storage.driver, mimeType, sizeBytes: file.length, checksum },
      }),
      this.prisma.visaDocument.updateMany({ where: { id: v.documentId, url: v.url }, data: { url, mimeType, sizeBytes: file.length } }),
    ]);
    await unlink(this.oldPath(key));
    out.moved.push(key);
  }

  /** Files still in the old folder: moved ones an earlier run could not remove any more, and strays. */
  private async leftovers(apply: boolean, out: DocumentsReport) {
    const folder = this.oldPath(OLD_FOLDER);
    if (!existsSync(folder)) return;
    const seen = new Set([...out.due]);
    for (const application of await readdir(folder, { withFileTypes: true })) {
      if (!application.isDirectory()) continue;
      for (const file of await readdir(join(folder, application.name))) {
        const key = `${OLD_FOLDER}/${application.name}/${file}`;
        if (seen.has(key)) continue;
        const moved = await this.prisma.visaDocumentVersion.findFirst({
          where: { storageKey: key, url: `private:${key}` }, select: { driver: true },
        });
        if (!moved || !(await this.storage.objectExists(key, moved.driver as StorageDriver))) {
          out.unreferenced.push(key);
          continue;
        }
        out.due.push(key);
        if (!apply) continue;
        try {
          await unlink(this.oldPath(key));
          out.moved.push(key);
        } catch (err) {
          out.failed.push({ item: key, error: message(err) });
        }
      }
    }
  }

  // ── For a person to judge ────────────────────────────────────────────────

  private review(): Promise<ReviewCount[]> {
    return this.prisma.$queryRaw<ReviewCount[]>`
      SELECT what, tenant_id::text AS "tenantId", count(*)::int AS count FROM (
        SELECT 'traveler document saved as a web link' AS what, tenant_id FROM plugin_crm.pilgrim_documents
         WHERE file_url NOT LIKE 'private:%'
        UNION ALL
        SELECT 'visa document saved as a web link', d.tenant_id
          FROM plugin_visa.visa_document_versions v JOIN plugin_visa.visa_documents d ON d.id = v.document_id
         WHERE v.storage_key IS NULL AND v.url NOT LIKE '/uploads/visa-documents/%' AND v.url NOT LIKE 'private:%'
        UNION ALL
        SELECT 'visa case with an old document list, taken over when the case is opened', tenant_id FROM plugin_visa.visa_applications
         WHERE jsonb_typeof(documents) = 'array' AND documents <> '[]'::jsonb
        UNION ALL
        SELECT 'traveler with male, SA and 1990-01-01 together, which older forms filled in by themselves', tenant_id FROM plugin_crm.pilgrims
         WHERE gender = 'MALE' AND nationality = 'SA' AND date_of_birth = DATE '1990-01-01' AND deleted_at IS NULL
      ) found GROUP BY what, tenant_id ORDER BY what, tenant_id`;
  }
}
