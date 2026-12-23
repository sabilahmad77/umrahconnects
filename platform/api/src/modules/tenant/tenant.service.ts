import { Injectable, NotFoundException, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import { Prisma, TenantStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { OrganizationChangeDto, UpdateTenantDto } from './dto/update-tenant.dto';
import { changedDetails, detailsToStore, pickDetails } from './organization-details';
import type { Principal } from '../auth/principal';
import { DocumentAccessService } from '../storage/document-access.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService, StorageDriver } from '../storage/storage.service';

/** Organization states in which the organization may (re)submit its verification. */
const KYC_SUBMITTABLE: TenantStatus[] = [TenantStatus.PENDING_KYC, TenantStatus.KYC_REJECTED];

/** What an organization sees of its own verification records. */
const KYC_OWN_FIELDS = {
  id: true, registrySource: true, verifiedAt: true, rejectionReason: true,
  createdAt: true, updatedAt: true, documents: true, requestedChanges: true,
} satisfies Prisma.TenantKycSelect;

/**
 * Content types of stored KYC files, keyed by the extension StorageService
 * chose from the file's magic bytes. The type recorded with a submission is
 * derived from this rather than taken from the request, because it later
 * becomes the Content-Type of the reviewer's download.
 */
const KYC_MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  tiff: 'image/tiff',
};

export interface KycDocumentInput {
  storageKey: string;
  driver?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  checksum?: string;
  type?: string;
}

@Injectable()
export class TenantService {
  private readonly logger = new Logger(TenantService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private storage: StorageService,
    private notifications: NotificationsService,
  ) {}

  async create(dto: CreateTenantDto, actor?: Principal) {
    const existing = await this.prisma.tenant.findUnique({ where: { slug: dto.slug } });
    if (existing) throw new ConflictException(`Organization slug '${dto.slug}' is already taken`);
    if (dto.type === 'PLATFORM') throw new BadRequestException('The platform organization cannot be created here');
    if (dto.parentTenantId) {
      const parent = await this.prisma.tenant.findFirst({ where: { id: dto.parentTenantId, deletedAt: null } });
      if (!parent) throw new BadRequestException('Parent organization not found');
    }

    const tenant = await this.prisma.tenant.create({
      data: {
        slug: dto.slug,
        name: dto.name,
        nameAr: dto.nameAr,
        type: dto.type,
        email: dto.email,
        phone: dto.phone,
        country: dto.country,
        licenseNumber: dto.licenseNumber,
        licenseCountry: dto.licenseCountry,
        licenseExpiry: dto.licenseExpiry ? new Date(dto.licenseExpiry) : undefined,
        regulatorySystem: dto.regulatorySystem,
        parentTenantId: dto.parentTenantId,
        settings: {},
      },
    });
    await this.audit.log({
      tenantId: tenant.id, actorId: actor?.sub, actorEmail: actor?.email ?? undefined, action: 'CREATE',
      namespace: 'core', resource: 'tenant', resourceId: tenant.id, metadata: { type: tenant.type },
    });
    this.logger.log(`Organization created: ${tenant.id} (${tenant.slug})`);
    return tenant;
  }

  async findById(id: string) {
    const tenant = await this.prisma.tenant.findFirst({
      where: { id, deletedAt: null },
      include: {
        subTenants: { where: { deletedAt: null }, select: { id: true, name: true, type: true, status: true } },
        pluginInstalls: { select: { pluginId: true, version: true, enabled: true, installedAt: true } },
      },
    });
    if (!tenant) throw new NotFoundException('Organization not found');
    return tenant;
  }

  /**
   * An organization's view of itself. `metadata` holds platform-internal notes
   * (who suspended or archived it, and why) and stays on the platform side.
   */
  static ownView<T extends { metadata?: unknown }>(tenant: T): Omit<T, 'metadata'> {
    const { metadata: _internal, ...rest } = tenant;
    return rest;
  }

  async findActiveBySlug(slug: string) {
    const tenant = await this.prisma.tenant.findFirst({
      where: { slug, deletedAt: null, status: TenantStatus.ACTIVE, type: { not: 'PLATFORM' } },
    });
    if (!tenant) throw new NotFoundException('Organization not found');
    return tenant;
  }

  /**
   * Contact details change at once. The details a reviewer verified (see REVIEWED_DETAILS) are
   * edited here only before the documents are submitted: afterwards the reviewer would decide on
   * something else than what is stored, and an approved organization asks for a change instead.
   */
  async update(actor: Principal, dto: UpdateTenantDto) {
    const tenant = await this.findById(actor.tenantId);
    const { email, phone, website } = dto;
    const changes = changedDetails(tenant, pickDetails(dto));
    const reviewed = Object.keys(changes).length > 0;
    if (reviewed && !KYC_SUBMITTABLE.includes(tenant.status)) {
      throw new ConflictException(
        tenant.status === TenantStatus.ACTIVE
          ? 'These details were verified. Ask for a change with supporting documents; it takes effect once approved'
          : 'These details are being reviewed and cannot change until there is a decision',
      );
    }
    if (email === null) throw new BadRequestException('email is required');
    const data = { ...detailsToStore(changes), email, phone, website };
    const { count } = await this.prisma.tenant.updateMany({
      where: { id: tenant.id, ...(reviewed ? { status: { in: KYC_SUBMITTABLE } } : {}) },
      data,
    });
    if (!count) throw new ConflictException('These details are being reviewed and cannot change until there is a decision');
    await this.audit.log({
      tenantId: tenant.id, actorId: actor.sub, actorEmail: actor.email ?? undefined, action: 'TENANT_CONFIG_CHANGE',
      namespace: 'core', resource: 'tenant', resourceId: tenant.id,
      metadata: { fields: Object.entries(data).filter(([, value]) => value !== undefined).map(([field]) => field) },
    });
    return this.findById(tenant.id);
  }

  /**
   * An approved organization asks to change its verified details. The organization itself is not
   * touched: it stays active under the approved details, and approving the record applies the
   * change (AdminService.approveKyc).
   */
  async requestChange(actor: Principal, dto: OrganizationChangeDto) {
    const tenant = await this.findById(actor.tenantId);
    if (tenant.status !== TenantStatus.ACTIVE) {
      throw new ConflictException('Only an approved organization asks for a change; edit the details directly instead');
    }
    if (tenant.type === 'PLATFORM') throw new BadRequestException('The platform organization has no verified details');
    const changes = changedDetails(tenant, pickDetails(dto));
    const fields = Object.keys(changes);
    if (!fields.length) throw new BadRequestException('Nothing differs from the approved details');
    const documents = this.normalizeKycDocuments(tenant.id, dto.documents);
    const record = await this.prisma.tenantKyc
      .create({
        data: {
          tenantId: tenant.id,
          registrySource: (changes.regulatorySystem?.to as any) ?? tenant.regulatorySystem ?? 'MANUAL',
          documents: documents as any,
          requestedChanges: changes as unknown as Prisma.InputJsonValue,
          requestedBy: actor.sub,
        },
      })
      .catch((error: { code?: string }) => {
        // The partial unique index decides between two requests sent at once.
        if (error?.code === 'P2002') {
          throw new ConflictException('A change is already waiting for review. Withdraw it to send a different one');
        }
        throw error;
      });
    await this.audit.log({
      tenantId: tenant.id, actorId: actor.sub, actorEmail: actor.email ?? undefined, action: 'TENANT_CONFIG_CHANGE',
      namespace: 'core', resource: 'tenant_kyc', resourceId: record.id,
      metadata: { changeRequested: true, fields, documents: documents.length },
    });
    return this.kycRecord(record.id, tenant.id);
  }

  /** Takes back a change nobody has decided yet, so that a corrected one can be sent. */
  async withdrawChange(actor: Principal, id: string) {
    const undecided = {
      id, tenantId: actor.tenantId, requestedChanges: { not: Prisma.DbNull }, verifiedAt: null, rejectionReason: null,
    };
    const request = await this.prisma.tenantKyc.findFirst({ where: undecided, select: { documents: true } });
    const { count } = await this.prisma.tenantKyc.deleteMany({ where: undecided });
    if (!count) throw new NotFoundException('There is no undecided change to withdraw');
    await this.audit.log({
      tenantId: actor.tenantId, actorId: actor.sub, actorEmail: actor.email ?? undefined, action: 'TENANT_CONFIG_CHANGE',
      namespace: 'core', resource: 'tenant_kyc', resourceId: id, metadata: { changeWithdrawn: true },
    });
    await this.removeUnusedDocuments(actor.tenantId, request?.documents);
    return { id, withdrawn: true };
  }

  /** The files of a request that no longer exists, unless another submission shows the same file. */
  private async removeUnusedDocuments(tenantId: string, documents: Prisma.JsonValue | undefined) {
    const listed = (value: unknown) => (Array.isArray(value) ? (value as { storageKey?: unknown; driver?: unknown }[]) : []);
    const others = await this.prisma.tenantKyc.findMany({ where: { tenantId }, select: { documents: true } });
    const used = new Set(others.flatMap((record) => listed(record.documents).map((doc) => doc.storageKey)));
    for (const doc of listed(documents)) {
      if (used.has(doc.storageKey) || !DocumentAccessService.isOwnKycKey(tenantId, doc.storageKey)) continue;
      await this.storage.remove(doc.storageKey as string, (doc.driver as StorageDriver | undefined) ?? 'local');
    }
  }

  /**
   * Submit (or, after a rejection, resubmit) the organization's verification.
   *
   * The organization moves to KYC_SUBMITTED and waits for a platform reviewer;
   * nothing here can make it ACTIVE. Only an approval in the admin KYC review
   * does that.
   */
  async submitKyc(
    actor: Principal,
    kyc: { registrySource: string; licenseNumber?: string; registryData?: any; documents?: KycDocumentInput[] },
  ) {
    const tenant = await this.findById(actor.tenantId);
    const documents = this.normalizeKycDocuments(tenant.id, kyc.documents);
    if (!KYC_SUBMITTABLE.includes(tenant.status)) {
      throw new BadRequestException(
        tenant.status === TenantStatus.KYC_SUBMITTED
          ? 'KYC is already under review'
          : 'This organization does not need KYC submission',
      );
    }
    const licenseNumber = kyc.licenseNumber?.trim();
    const record = await this.prisma.$transaction(async (tx) => {
      // The status precondition is re-checked by the write itself, so a double
      // click (or two administrators submitting at once) records one submission.
      const moved = await tx.tenant.updateMany({
        where: { id: tenant.id, status: { in: KYC_SUBMITTABLE } },
        data: { status: TenantStatus.KYC_SUBMITTED, ...(licenseNumber ? { licenseNumber } : {}) },
      });
      if (!moved.count) throw new BadRequestException('KYC is already under review');
      return tx.tenantKyc.create({
        data: {
          tenantId: tenant.id,
          registrySource: kyc.registrySource as any,
          registryData: kyc.registryData ?? undefined,
          documents: documents as any,
        },
      });
    });
    await this.audit.log({
      tenantId: tenant.id, actorId: actor.sub, actorEmail: actor.email ?? undefined, action: 'TENANT_CONFIG_CHANGE',
      namespace: 'core', resource: 'tenant_kyc', resourceId: record.id,
      beforeState: { status: tenant.status }, afterState: { status: TenantStatus.KYC_SUBMITTED },
      metadata: { submitted: true, resubmission: tenant.status === TenantStatus.KYC_REJECTED, documents: documents.length },
    });
    await this.notifications.notifyPlatformAdmins('kyc-review', {
      actorUserId: actor.sub, title: 'An organization is waiting for verification',
      body: 'Open the verification queue to review its documents.', link: '/admin-kyc',
    });
    return record;
  }

  /**
   * Rebuilds each document reference from what the server knows. Only files
   * this organization uploaded through POST /documents/kyc are accepted (the
   * storage key carries the organization id), a file cannot be attached twice,
   * and the content type comes from the stored file rather than the request.
   */
  private normalizeKycDocuments(tenantId: string, documents: KycDocumentInput[] = []) {
    DocumentAccessService.assertKycDocuments(tenantId, documents);
    if (!documents.length) throw new BadRequestException('Upload at least one verification document');
    const seen = new Set<string>();
    return documents.map((doc) => {
      if (!doc?.storageKey) throw new BadRequestException('Every document must reference an uploaded file');
      if (seen.has(doc.storageKey)) throw new BadRequestException('The same document is attached more than once');
      seen.add(doc.storageKey);
      const extension = doc.storageKey.split('.').pop()?.toLowerCase() ?? '';
      const mimeType = KYC_MIME_BY_EXTENSION[extension];
      if (!mimeType) throw new BadRequestException('This document type is not accepted for verification');
      return {
        storageKey: doc.storageKey,
        driver: this.storage.driver,
        name: (doc.name?.trim() || 'Verification document').slice(0, 200),
        mimeType,
        ...(typeof doc.sizeBytes === 'number' && doc.sizeBytes >= 0 ? { sizeBytes: Math.floor(doc.sizeBytes) } : {}),
        ...(doc.checksum ? { checksum: doc.checksum } : {}),
        ...(doc.type ? { type: doc.type } : {}),
      };
    });
  }

  /**
   * The organization's own submissions, newest first. `updatedAt` is when a
   * reviewer last decided the record, so the organization can see when it was
   * approved or sent back.
   */
  kycHistory(tenantId: string) {
    return this.prisma.tenantKyc.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      select: KYC_OWN_FIELDS,
    });
  }

  private kycRecord(id: string, tenantId: string) {
    return this.prisma.tenantKyc.findFirstOrThrow({ where: { id, tenantId }, select: KYC_OWN_FIELDS });
  }

  getSubAgents(tenantId: string) {
    return this.prisma.tenant.findMany({
      where: { parentTenantId: tenantId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, slug: true, type: true, status: true, country: true, createdAt: true },
    });
  }

  getInstalledPlugins(tenantId: string) {
    return this.prisma.tenantPlugin.findMany({
      where: { tenantId },
      orderBy: { installedAt: 'desc' },
    });
  }
}
