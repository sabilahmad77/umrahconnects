import { Injectable, Logger, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { VisaDocumentStatus, Prisma } from '@prisma/client';
import { saudiToday } from '../../common/dates';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { auditStates } from '../audit/audit-details';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';

export interface DocActor { sub?: string; email?: string; tenantId?: string }

/** Terminal-ish states that a plain status edit must not jump into blindly. */
const DECISION_STATUSES: VisaDocumentStatus[] = [
  VisaDocumentStatus.VERIFIED,
  VisaDocumentStatus.REJECTED,
];

const CHANGED_MEANWHILE = 'This document changed meanwhile. Refresh and try again.';

@Injectable()
export class VisaDocumentsService {
  private readonly logger = new Logger(VisaDocumentsService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private notifications: NotificationsService,
    private storage: StorageService,
  ) {}

  // ── helpers ────────────────────────────────────────────────────────────

  private async mustFindApplication(tenantId: string, applicationId: string) {
    if (!tenantId) throw new BadRequestException('Missing tenant context');
    if (!applicationId) throw new BadRequestException('Application id is required');
    const app = await this.prisma.visaApplication.findFirst({
      where: { id: applicationId, tenantId },
      select: { id: true, applicationNumber: true, createdBy: true, pilgrimId: true, status: true },
    });
    if (!app) throw new NotFoundException('Visa application not found');
    return app;
  }

  /** A cancelled application is closed: its documents are kept as they were. */
  private async mustFindOpenApplication(tenantId: string, applicationId: string) {
    const app = await this.mustFindApplication(tenantId, applicationId);
    if (app.status === 'CANCELLED') {
      throw new ConflictException('This application is cancelled; its documents can no longer change');
    }
    return app;
  }

  private async mustFindDoc(tenantId: string, applicationId: string, docId: string) {
    await this.mustFindApplication(tenantId, applicationId);
    if (!docId) throw new BadRequestException('Document id is required');
    const doc = await this.prisma.visaDocument.findFirst({
      where: { id: docId, tenantId, applicationId },
    });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  /** Expiry is derived, never a stored lie: a past expiresAt reads EXPIRED. */
  private decorate<T extends { expiresAt: Date | null; status: VisaDocumentStatus }>(doc: T) {
    const isExpired = !!doc.expiresAt && doc.expiresAt < saudiToday();
    return {
      ...doc,
      isExpired,
      effectiveStatus: isExpired && doc.status !== VisaDocumentStatus.MISSING
        ? VisaDocumentStatus.EXPIRED
        : doc.status,
    };
  }

  private async trail(
    tenantId: string, actor: DocActor | undefined, action: string,
    docId: string, before?: unknown, after?: unknown, metadata?: Record<string, unknown>,
  ) {
    await this.audit.log({
      tenantId,
      actorId: actor?.sub,
      actorEmail: actor?.email,
      action,
      namespace: 'visa',
      resource: 'visa_document',
      resourceId: docId,
      ...auditStates('visa_document', before, after),
      metadata,
    });
  }

  /** Notify whoever owns the application. */
  private notifyOwner(
    tenantId: string, ownerId: string | null | undefined, actor: DocActor | undefined,
    title: string, body: string, link: string, data: Record<string, unknown>,
  ) {
    return this.notifications.notifyMember(tenantId, ownerId, 'visa:application:manage', {
      actorUserId: actor?.sub, type: 'VISA_STATUS', title, body, link, data,
    });
  }

  // ── queries ────────────────────────────────────────────────────────────

  /**
   * Documents used to live as a JSON array on the application. Import any legacy
   * entries before an application's documents are first read or added, so existing
   * records are not orphaned by the move to a real table.
   *
   * Emptying the JSON is the claim: a concurrent reader waits on that row and then
   * finds nothing to do, and a document deleted later is never imported again. An
   * application that already has rows was imported earlier: its rows are the record,
   * since they may have been deleted or given files since then. What is dropped goes
   * to the audit log in the same transaction, so it can still be recovered.
   */
  /**
   * Move an application's legacy JSON documents into document rows, once.
   *
   * B14: an entry's `addedAt` that is not a date is ignored (the row gets the import time)
   * instead of failing the whole list on every request. Rows the application ever had prove
   * the JSON was already superseded, including rows deleted since (their upload and delete
   * are in the audit trail), so a deleted document is never brought back; the JSON is then
   * cleared, and that clearing is audited with the user whose request did it.
   */
  private async migrateLegacy(tenantId: string, applicationId: string, actor?: DocActor) {
    const app = await this.prisma.visaApplication.findFirst({
      where: { id: applicationId, tenantId },
      select: { documents: true },
    });
    const legacy = Array.isArray(app?.documents) ? (app!.documents as any[]) : [];
    if (!legacy.length) return;
    const imported = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.visaApplication.updateMany({
        where: { id: applicationId, tenantId, NOT: { documents: { equals: [] } } },
        data: { documents: [] },
      });
      if (claimed.count === 0) return null;
      const hadRows =
        (await tx.visaDocument.count({ where: { tenantId, applicationId } })) > 0 ||
        (await tx.auditLog.count({
          where: {
            tenantId,
            resource: 'visa_document',
            metadata: { path: ['applicationId'], equals: applicationId },
          },
        })) > 0;
      if (hadRows) {
        await tx.auditLog.create({
          data: {
            tenantId,
            actorId: actor?.sub,
            actorEmail: actor?.email,
            action: 'UPDATE',
            namespace: 'visa',
            resource: 'visa_document',
            resourceId: applicationId,
            beforeState: legacy as Prisma.InputJsonValue,
            afterState: [],
            metadata: { applicationId, legacyDocumentsCleared: true },
          },
        });
        return 0;
      }
      for (const d of legacy) {
        // The list was typed by whoever filed the case. It can say a file is there, not that a
        // reviewer accepted it, so an imported document always waits for a decision.
        const status = String(d?.status ?? 'MISSING').toUpperCase() === 'VERIFIED'
          ? d?.url ? VisaDocumentStatus.RECEIVED : VisaDocumentStatus.MISSING
          : (String(d?.status ?? 'MISSING').toUpperCase() as VisaDocumentStatus);
        const doc = await tx.visaDocument.create({
          data: {
            tenantId,
            applicationId,
            name: String(d?.name ?? 'Untitled document').slice(0, 200),
            type: String(d?.type ?? 'OTHER').slice(0, 60),
            status: (Object.values(VisaDocumentStatus) as string[]).includes(status)
              ? status : VisaDocumentStatus.MISSING,
            url: d?.url ?? null,
            version: d?.url ? 1 : 0,
            createdAt: VisaDocumentsService.legacyDate(d?.addedAt),
          },
        });
        if (d?.url) {
          await tx.visaDocumentVersion.create({
            data: { documentId: doc.id, version: 1, url: d.url, driver: 'local' },
          });
        }
      }
      return legacy.length;
    });
    if (imported) {
      this.logger.log(`Imported ${imported} legacy document(s) for application ${applicationId}`);
    }
  }

  /** A legacy entry's `addedAt`, when it is a real date. */
  private static legacyDate(v: unknown): Date | undefined {
    if (typeof v !== 'string' && typeof v !== 'number') return undefined;
    const at = new Date(v);
    return Number.isNaN(at.getTime()) ? undefined : at;
  }

  async list(tenantId: string, applicationId: string, actor?: DocActor) {
    await this.mustFindApplication(tenantId, applicationId);
    await this.migrateLegacy(tenantId, applicationId, actor);
    const docs = await this.prisma.visaDocument.findMany({
      where: { tenantId, applicationId },
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { versions: true } } },
    });
    return docs.map((d) => ({ ...this.decorate(d), versionCount: d._count.versions }));
  }

  async findOne(tenantId: string, applicationId: string, docId: string) {
    const doc = await this.mustFindDoc(tenantId, applicationId, docId);
    const versions = await this.prisma.visaDocumentVersion.findMany({
      where: { documentId: docId },
      orderBy: { version: 'desc' },
    });
    return { ...this.decorate(doc), versions };
  }

  async versions(tenantId: string, applicationId: string, docId: string) {
    await this.mustFindDoc(tenantId, applicationId, docId);
    return this.prisma.visaDocumentVersion.findMany({
      where: { documentId: docId },
      orderBy: { version: 'desc' },
    });
  }

  /** Tenant-wide document register, used by the /visa-documents screen. */
  async listAll(tenantId: string, filters: { status?: string; expiringInDays?: number } = {}) {
    const where: Prisma.VisaDocumentWhereInput = { tenantId };
    if (filters.status && filters.status !== 'EXPIRED') {
      where.status = filters.status as VisaDocumentStatus;
    }
    if (filters.status === 'EXPIRED') {
      where.expiresAt = { lt: saudiToday() };
      where.status = { not: VisaDocumentStatus.MISSING };
    }
    if (filters.expiringInDays != null) {
      const until = new Date(Date.now() + filters.expiringInDays * 86400000);
      where.expiresAt = { gte: saudiToday(), lte: until };
    }

    const docs = await this.prisma.visaDocument.findMany({
      where, orderBy: { updatedAt: 'desc' }, take: 500,
    });
    const appIds = [...new Set(docs.map((d) => d.applicationId))];
    const apps = await this.prisma.visaApplication.findMany({
      where: { id: { in: appIds } },
      select: { id: true, applicantName: true, applicationNumber: true, status: true },
    });
    const byId = new Map(apps.map((a) => [a.id, a]));
    return docs.map((d) => ({
      ...this.decorate(d),
      application: byId.get(d.applicationId) ?? null,
    }));
  }

  async stats(tenantId: string) {
    const [byStatusRaw, expired, expiringSoon, total] = await Promise.all([
      this.prisma.visaDocument.groupBy({ by: ['status'], where: { tenantId }, _count: true }),
      this.prisma.visaDocument.count({
        where: { tenantId, expiresAt: { lt: saudiToday() }, status: { not: VisaDocumentStatus.MISSING } },
      }),
      this.prisma.visaDocument.count({
        where: { tenantId, expiresAt: { gte: saudiToday(), lte: new Date(Date.now() + 30 * 86400000) } },
      }),
      this.prisma.visaDocument.count({ where: { tenantId } }),
    ]);
    const byStatus: Record<string, number> = Object.fromEntries(
      Object.values(VisaDocumentStatus).map((s) => [s, 0]),
    );
    byStatusRaw.forEach((r) => { byStatus[r.status] = r._count; });
    return { total, byStatus, expired, expiringSoon, storage: this.storage.status };
  }

  // ── mutations ──────────────────────────────────────────────────────────

  async create(
    tenantId: string, applicationId: string,
    dto: { name: string; type?: string; url?: string; status?: string; expiresAt?: string; notes?: string },
    actor?: DocActor,
  ) {
    await this.mustFindOpenApplication(tenantId, applicationId);
    const name = (dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('Document name is required');
    await this.migrateLegacy(tenantId, applicationId, actor);

    const requested = this.coerceStatus(dto.status);
    this.assertRecordableStatus(requested);
    const status = requested ?? (dto.url ? VisaDocumentStatus.RECEIVED : VisaDocumentStatus.MISSING);
    const doc = await this.prisma.visaDocument.create({
      data: {
        tenantId,
        applicationId,
        name,
        type: dto.type ?? 'OTHER',
        status,
        url: dto.url ?? null,
        version: dto.url ? 1 : 0,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        notes: dto.notes,
        createdBy: actor?.sub,
      },
    });

    // A document created straight from a URL still gets a version-1 record,
    // so history is complete no matter how the file arrived.
    if (dto.url) {
      await this.prisma.visaDocumentVersion.create({
        data: { documentId: doc.id, version: 1, url: dto.url, driver: 'local', uploadedBy: actor?.sub },
      });
    }

    await this.trail(tenantId, actor, 'DOCUMENT_UPLOAD', doc.id, undefined, doc, { applicationId });
    return this.decorate(doc);
  }

  /**
   * Only MISSING and RECEIVED are recorded by hand. VERIFIED and REJECTED are
   * attributable decisions (verify / reject) and EXPIRED is derived from the date.
   */
  private assertRecordableStatus(status?: VisaDocumentStatus) {
    if (status && !([VisaDocumentStatus.MISSING, VisaDocumentStatus.RECEIVED] as VisaDocumentStatus[]).includes(status)) {
      throw new BadRequestException(
        status === VisaDocumentStatus.EXPIRED
          ? 'EXPIRED follows the document expiry date; set expiresAt instead'
          : `Use /verify or /reject to move a document to ${status} so the decision is attributable`,
      );
    }
  }

  private coerceStatus(v?: string): VisaDocumentStatus | undefined {
    if (!v) return undefined;
    const up = String(v).toUpperCase();
    if (!(Object.values(VisaDocumentStatus) as string[]).includes(up)) {
      throw new BadRequestException(
        `status must be one of: ${Object.values(VisaDocumentStatus).join(', ')}`,
      );
    }
    return up as VisaDocumentStatus;
  }

  /** Upload (or replace) the file behind a document — creates a new version. */
  async addVersion(
    tenantId: string, applicationId: string, docId: string,
    file: { buffer: Buffer; originalname: string; mimetype?: string },
    actor?: DocActor,
  ) {
    const app = await this.mustFindOpenApplication(tenantId, applicationId);
    const before = await this.mustFindDoc(tenantId, applicationId, docId);
    if (!file?.buffer) throw new BadRequestException('No file uploaded (field name must be "file")');

    const stored = await this.storage.put({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      prefix: `visa-documents/${applicationId}`,
    });

    const nextVersion = before.version + 1;
    const doc = await this.prisma.$transaction(async (tx) => {
      // Conditional on the version read above: of two uploads at once, one is told to retry.
      const saved = await tx.visaDocument.updateMany({
        where: { id: docId, tenantId, version: before.version },
        data: {
          url: stored.url,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          version: nextVersion,
          // A replacement invalidates any previous decision.
          status: VisaDocumentStatus.RECEIVED,
          verifiedAt: null,
          verifiedBy: null,
          rejectedAt: null,
          rejectionReason: null,
        },
      });
      if (!saved.count) throw new ConflictException(CHANGED_MEANWHILE);
      await tx.visaDocumentVersion.updateMany({
        where: { documentId: docId, replacedAt: null },
        data: { replacedAt: new Date() },
      });
      await tx.visaDocumentVersion.create({
        data: {
          documentId: docId,
          version: nextVersion,
          url: stored.url,
          storageKey: stored.storageKey,
          driver: stored.driver,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          checksum: stored.checksum,
          uploadedBy: actor?.sub,
        },
      });
      return tx.visaDocument.findUniqueOrThrow({ where: { id: docId } });
    }).catch(async (e) => {
      // Nothing points at the file that was just stored.
      await this.storage.remove(stored.storageKey, stored.driver).catch(() => undefined);
      throw e;
    });

    await this.trail(tenantId, actor, 'DOCUMENT_UPLOAD', docId, before, doc, {
      applicationId, version: nextVersion, driver: stored.driver, replaced: before.version > 0,
    });
    await this.notifyOwner(
      tenantId, app.createdBy, actor,
      `Document ${before.version > 0 ? 'replaced' : 'uploaded'}: ${before.name}`,
      `Version ${nextVersion} for application ${app.applicationNumber ?? app.id.slice(0, 8)}`,
      `/compliance/${applicationId}`,
      { applicationId, documentId: docId, version: nextVersion },
    );
    return this.decorate(doc);
  }

  async updateStatus(
    tenantId: string, applicationId: string, docId: string,
    body: { status?: string; url?: string; expiresAt?: string; notes?: string },
    actor?: DocActor,
  ) {
    await this.mustFindOpenApplication(tenantId, applicationId);
    const before = await this.mustFindDoc(tenantId, applicationId, docId);
    const status = this.coerceStatus(body?.status);
    // Verification decisions carry an actor and a timestamp; a plain status
    // edit must not fabricate one.
    this.assertRecordableStatus(status);
    // A file only ever arrives through a new version, so the history stays complete
    // and a decision on the old file cannot silently cover a different one.
    if (body.url !== undefined && body.url !== before.url) {
      throw new BadRequestException('Upload the file as a new version (POST …/versions) instead of changing its link');
    }
    if (status && status !== before.status && DECISION_STATUSES.includes(before.status)) {
      throw new BadRequestException(
        `This document is ${before.status}; upload a new version (which reopens it) or use /verify or /reject`,
      );
    }
    if (status === VisaDocumentStatus.MISSING && before.url) {
      throw new BadRequestException('A document with a file cannot be marked missing; upload a replacement instead');
    }

    const data: Prisma.VisaDocumentUpdateInput = {};
    if (status) data.status = status;
    if (body.notes !== undefined) data.notes = body.notes;
    if (body.expiresAt !== undefined) data.expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    if (!Object.keys(data).length) throw new BadRequestException('No document fields supplied');
    // The expiry date is part of what the reviewer accepted: another date needs another look.
    const newExpiry = data.expiresAt as Date | null | undefined;
    if (
      before.status === VisaDocumentStatus.VERIFIED && newExpiry !== undefined &&
      (newExpiry?.getTime() ?? null) !== (before.expiresAt?.getTime() ?? null)
    ) {
      Object.assign(data, { status: VisaDocumentStatus.RECEIVED, verifiedAt: null, verifiedBy: null });
    }

    const doc = await this.prisma.visaDocument.update({ where: { id: docId }, data });
    await this.trail(tenantId, actor, 'UPDATE', docId, before, doc, { applicationId });
    return this.decorate(doc);
  }

  /** Saves a decision only on the file and state the reviewer saw. */
  private async decide(
    tenantId: string, before: { id: string; version: number; status: VisaDocumentStatus },
    data: Prisma.VisaDocumentUpdateManyMutationInput,
  ) {
    const saved = await this.prisma.visaDocument.updateMany({
      where: { id: before.id, tenantId, version: before.version, status: before.status },
      data,
    });
    if (!saved.count) throw new ConflictException(CHANGED_MEANWHILE);
    return this.prisma.visaDocument.findUniqueOrThrow({ where: { id: before.id } });
  }

  async verify(tenantId: string, applicationId: string, docId: string, actor?: DocActor) {
    const app = await this.mustFindOpenApplication(tenantId, applicationId);
    const before = await this.mustFindDoc(tenantId, applicationId, docId);
    if (before.status === VisaDocumentStatus.MISSING || !before.url) {
      throw new BadRequestException('Cannot verify a document that has no file');
    }
    if (before.status === VisaDocumentStatus.VERIFIED) {
      throw new BadRequestException('Document is already verified');
    }
    if (before.expiresAt && before.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Cannot verify an expired document — request a current copy');
    }

    const doc = await this.decide(tenantId, before, {
      status: VisaDocumentStatus.VERIFIED,
      verifiedAt: new Date(),
      verifiedBy: actor?.sub,
      rejectedAt: null,
      rejectionReason: null,
    });
    await this.trail(tenantId, actor, 'VISA_STATUS_CHANGE', docId, before, doc, { applicationId, decision: 'VERIFIED' });
    await this.notifyOwner(
      tenantId, app.createdBy, actor, `Document verified: ${doc.name}`,
      `Application ${app.applicationNumber ?? app.id.slice(0, 8)}`, `/compliance/${applicationId}`,
      { applicationId, documentId: docId },
    );
    return this.decorate(doc);
  }

  async reject(tenantId: string, applicationId: string, docId: string, reason: string, actor?: DocActor) {
    const app = await this.mustFindOpenApplication(tenantId, applicationId);
    const before = await this.mustFindDoc(tenantId, applicationId, docId);
    const clean = (reason ?? '').trim();
    if (clean.length < 3) throw new BadRequestException('A rejection reason is required');
    if (before.status === VisaDocumentStatus.REJECTED) {
      throw new BadRequestException('Document is already rejected');
    }

    const doc = await this.decide(tenantId, before, {
      status: VisaDocumentStatus.REJECTED,
      rejectedAt: new Date(),
      rejectionReason: clean,
      verifiedAt: null,
      verifiedBy: null,
    });
    await this.trail(tenantId, actor, 'VISA_STATUS_CHANGE', docId, before, doc, { applicationId, decision: 'REJECTED' });
    await this.notifyOwner(
      tenantId, app.createdBy, actor, `Document rejected: ${doc.name}`, `Application ${app.applicationNumber ?? app.id.slice(0, 8)}. Open it to see why.`,
      `/compliance/${applicationId}`, { applicationId, documentId: docId },
    );
    await this.notifications.notifyLinkedTravelers(tenantId, [app.pilgrimId], {
      actorUserId: actor?.sub, type: 'VISA_STATUS', title: 'A document for your visa needs to be replaced',
      body: 'Contact your travel organizer to send a new one.', link: '/travel-plan', email: 'visa-update',
    });
    return this.decorate(doc);
  }

  async remove(tenantId: string, applicationId: string, docId: string, actor?: DocActor, opts: { canManage?: boolean } = {}) {
    await this.mustFindOpenApplication(tenantId, applicationId);
    const before = await this.mustFindDoc(tenantId, applicationId, docId);
    if (before.status === VisaDocumentStatus.VERIFIED && !opts.canManage) {
      throw new ForbiddenException('Removing a verified document requires visa:application:manage');
    }
    const versions = await this.prisma.visaDocumentVersion.findMany({ where: { documentId: docId } });
    await this.prisma.visaDocument.delete({ where: { id: docId } });
    for (const v of versions) await this.storage.remove(v.storageKey, v.driver as any);
    await this.trail(tenantId, actor, 'DOCUMENT_DELETE', docId, before, undefined, { applicationId });
    return { deleted: true, id: docId };
  }
}
