import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PilgrimDocument } from '@prisma/client';
import { calendarDay } from '../../common/dates';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { auditDetails } from '../audit/audit-details';
import type { Principal } from '../auth/principal';
import { StorageService, type StorageDriver } from '../storage/storage.service';
import { AddDocumentDto } from './dto/add-document.dto';

/** Every file of one traveler lives here, so permanent deletion can remove the folder. */
export const travelerFolder = (pilgrimId: string) => `traveler-documents/${pilgrimId}`;

/**
 * What the API says about a document. An uploaded file has no address: it opens through
 * GET /documents/traveler/:id/url. `linked` marks an older entry that is only a web link.
 */
export function presentTravelerDocument({ storageKey, driver: _driver, fileUrl, ...doc }: PilgrimDocument) {
  return { ...doc, linked: !storageKey, fileUrl: storageKey ? null : fileUrl };
}

/** Passport scans and other papers of a traveler: private files, never web links. */
@Injectable()
export class TravelerDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async add(actor: Principal, pilgrimId: string, dto: AddDocumentDto, file: Express.Multer.File) {
    const { tenantId } = actor;
    // Checked before storing, so a wrong id leaves no file behind, and again below under a lock.
    await this.mustFindTraveler(this.prisma, tenantId, pilgrimId);
    if (dto.replacesId) await this.mustFindDocument(this.prisma, tenantId, pilgrimId, dto.replacesId);

    const stored = await this.storage.put({
      buffer: file.buffer, originalName: file.originalname, mimeType: file.mimetype, prefix: travelerFolder(pilgrimId),
    });
    let saved: { doc: PilgrimDocument; replaced: PilgrimDocument | null };
    try {
      saved = await this.prisma.$transaction(async (tx) => {
        // Permanent deletion takes the same row lock: a file cannot arrive behind its back.
        await tx.$queryRaw`SELECT id FROM plugin_crm.pilgrims WHERE id = ${pilgrimId}::uuid FOR UPDATE`;
        await this.mustFindTraveler(tx, tenantId, pilgrimId);
        const replaced = dto.replacesId ? await this.mustFindDocument(tx, tenantId, pilgrimId, dto.replacesId) : null;
        if (replaced) await tx.pilgrimDocument.delete({ where: { id: replaced.id } });
        const doc = await tx.pilgrimDocument.create({
          data: {
            tenantId, pilgrimId, type: dto.type,
            fileName: fileName(file.originalname),
            fileUrl: stored.url, storageKey: stored.storageKey, driver: stored.driver,
            mimeType: stored.mimeType, fileSizeBytes: stored.sizeBytes,
            expiresAt: dto.expiresAt ? calendarDay(dto.expiresAt) : undefined,
            version: (replaced?.version ?? 0) + 1,
            createdBy: actor.sub,
          },
        });
        return { doc, replaced };
      });
    } catch (e) {
      // Nothing points at the file that was just stored.
      await this.storage.remove(stored.storageKey, stored.driver);
      throw e;
    }
    if (saved.replaced) await this.storage.remove(saved.replaced.storageKey, saved.replaced.driver as StorageDriver);
    await this.record(actor, 'DOCUMENT_UPLOAD', saved.doc, { replaced: !!saved.replaced });
    return presentTravelerDocument(saved.doc);
  }

  async remove(actor: Principal, pilgrimId: string, docId: string) {
    await this.mustFindTraveler(this.prisma, actor.tenantId, pilgrimId);
    const doc = await this.mustFindDocument(this.prisma, actor.tenantId, pilgrimId, docId);
    const { count } = await this.prisma.pilgrimDocument.deleteMany({ where: { id: doc.id, tenantId: actor.tenantId } });
    if (!count) throw new NotFoundException('Document not found');
    await this.storage.remove(doc.storageKey, doc.driver as StorageDriver);
    await this.record(actor, 'DOCUMENT_DELETE', doc);
    return { id: doc.id, deleted: true };
  }

  private async mustFindTraveler(db: Prisma.TransactionClient, tenantId: string, id: string) {
    const found = await db.pilgrim.findFirst({ where: { id, tenantId, deletedAt: null }, select: { id: true } });
    if (!found) throw new NotFoundException('Traveler not found');
  }

  private async mustFindDocument(db: Prisma.TransactionClient, tenantId: string, pilgrimId: string, id: string) {
    const doc = await db.pilgrimDocument.findFirst({ where: { id, tenantId, pilgrimId } });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private record(actor: Principal, action: 'DOCUMENT_UPLOAD' | 'DOCUMENT_DELETE', doc: PilgrimDocument, metadata = {}) {
    const state = auditDetails('traveler_document', { ...doc, linked: !doc.storageKey });
    return this.audit.log({
      tenantId: actor.tenantId, actorId: actor.sub, actorEmail: actor.email ?? undefined,
      action, namespace: 'crm', resource: 'traveler_document', resourceId: doc.id,
      ...(action === 'DOCUMENT_DELETE' ? { beforeState: state } : { afterState: state }),
      metadata: { pilgrimId: doc.pilgrimId, ...metadata },
    });
  }
}

/** Browsers send the name as UTF-8, which the upload parser reads as Latin-1: Arabic names need it undone. */
function fileName(original: string) {
  const utf8 = Buffer.from(original, 'latin1').toString('utf8');
  const name = utf8.includes('\uFFFD') ? original : utf8;
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(-255) || 'document';
}
