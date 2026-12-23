import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, VisaStatus } from '@prisma/client';
import { assertVersion, atVersion, changedMeanwhile, NEXT_VERSION } from '../../common/edit-version';
import { leadingTotal } from '../../common/currency';
import { expiringRecords } from '../reminders/expiring-records';
import { PrismaService } from '../../prisma/prisma.service';
import { calendarDay, saudiToday } from '../../common/dates';
import { type Notice, NotificationsService } from '../notifications/notifications.service';
import { assertAllOwned, assertOwnedIfPresent, requireId } from '../../common/tenant-scope';
import { LegacyVisaDocumentDto, QueryVisaDto, VISA_DECISION_STATUSES } from './dto/compliance.dto';
import { VisaDocumentsService } from './visa-documents.service';
import { ReferenceNumberService } from '../references/reference-number.service';
import {
  BLOCKING_DOCUMENT_STATUSES, VISA_EDIT_STATUSES, VISA_TERMINAL_STATUSES, VISA_TRANSITIONS,
  assertVisaTransition,
} from './visa-workflow';

const OPERATOR_TENANT_TYPES = ['OPERATOR', 'MU_ASSASA', 'SUB_AGENT'];

export interface VisaActor {
  sub?: string;
  /** Whether the caller holds visa:application:manage (resolved by the controller). */
  canManage?: boolean;
}

interface TransitionExtras {
  visaNumber?: string;
  reason?: string;
  expiresAt?: Date | null;
  note?: string;
}

const pilgrimName = (p: any) =>
  p ? [p.firstNameEn, p.lastNameEn].filter(Boolean).join(' ').trim() || p.firstNameAr || null : null;

const ASK_ORGANIZER = 'Contact your travel organizer about the next step.';
const SEE_PLAN = 'Open your travel plan to see the details.';
/** What the traveler hears for each status; only what they wait for or must act on is emailed. */
const TRAVELER_VISA_NEWS: Record<string, Pick<Notice, 'title' | 'body' | 'email'> | undefined> = {
  SUBMITTED: { title: 'Your visa application was submitted', body: SEE_PLAN },
  UNDER_REVIEW: { title: 'Your visa application is under review', body: SEE_PLAN },
  DOCUMENTS_COLLECTING: { title: 'Your visa application needs more documents', body: ASK_ORGANIZER, email: 'visa-update' },
  APPROVED: { title: 'Your visa was approved', body: SEE_PLAN, email: 'visa-approved' },
  REJECTED: { title: 'Your visa application was rejected', body: ASK_ORGANIZER, email: 'visa-update' },
  CANCELLED: { title: 'Your visa application was cancelled', body: ASK_ORGANIZER, email: 'visa-update' },
  EXPIRED: { title: 'Your visa expired', body: ASK_ORGANIZER, email: 'visa-update' },
};

@Injectable()
export class ComplianceService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private docs: VisaDocumentsService,
    private references: ReferenceNumberService, // eng100-fx3
  ) {}

  /**
   * Every application carries the moves the server will accept next, so the UI never offers a dead end.
   * F13: no payment is linked to visa applications, so their stored payment status never changes;
   * it is neither accepted nor returned (the fee is billed as a Finance invoice).
   */
  private serialize(v: any) {
    if (!v) return v;
    const { paymentStatus: _untracked, ...row } = v;
    return {
      ...row,
      priceCents: v.priceCents != null ? Number(v.priceCents) : 0,
      allowedTransitions: VISA_TRANSITIONS[v.status] ?? [],
    };
  }

  async findVisas(tenantId: string, query: QueryVisaDto) {
    const { status, system, pilgrimId, bookingId, search, page = 1, limit = 20 } = query;
    const skip = (+page - 1) * +limit;
    const where: Prisma.VisaApplicationWhereInput = { tenantId };
    if (status) where.status = status;
    if (system) where.regulatorySystem = system;
    if (pilgrimId) where.pilgrimId = pilgrimId;
    if (bookingId) where.bookingId = bookingId;
    if (query.expiring) where.id = { in: (await expiringRecords(this.prisma, 'VISA', tenantId, saudiToday())).map((r) => r.id) };
    if (search) where.OR = [
      { applicantName: { contains: search, mode: 'insensitive' } },
      { applicantPassport: { contains: search, mode: 'insensitive' } },
      { applicationNumber: { contains: search, mode: 'insensitive' } },
      { externalRef: { contains: search, mode: 'insensitive' } },
    ];
    const [items, total] = await Promise.all([
      this.prisma.visaApplication.findMany({
        where, skip, take: +limit,
        orderBy: query.expiring ? [{ expiresAt: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.visaApplication.count({ where }),
    ]);
    // Applications filed for a traveler record show that traveler; tenant-scoped so a
    // stale foreign link can never expose another organization's passport data.
    const pilgrimIds = [...new Set(items.map((v) => v.pilgrimId).filter(Boolean))] as string[];
    const pilgrims = pilgrimIds.length
      ? await this.prisma.pilgrim.findMany({
          where: { id: { in: pilgrimIds }, tenantId },
          select: { id: true, firstNameEn: true, lastNameEn: true, firstNameAr: true, passportNumber: true, nationality: true },
        })
      : [];
    const byId = new Map(pilgrims.map((p) => [p.id, p]));
    return {
      items: items.map((v) => ({ ...this.serialize(v), pilgrim: v.pilgrimId ? byId.get(v.pilgrimId) ?? null : null })),
      total, page: +page, limit: +limit, totalPages: Math.ceil(total / +limit),
    };
  }

  async findVisaById(tenantId: string, id: string) {
    const visa = await this.prisma.visaApplication.findFirst({ where: { id: requireId(id, 'Visa application'), tenantId } });
    if (!visa) throw new NotFoundException('Visa application not found');
    // Hydrate the linked pilgrim (if any) for display
    let pilgrim: any = null;
    if (visa.pilgrimId) {
      // Tenant-scoped: a stale/foreign pilgrimId must never expose another tenant's passport data.
      pilgrim = await this.prisma.pilgrim.findFirst({
        where: { id: visa.pilgrimId, tenantId },
        select: { id: true, firstNameEn: true, lastNameEn: true, firstNameAr: true, passportNumber: true, nationality: true, email: true, phone: true },
      });
    }
    return { ...this.serialize(visa), pilgrim };
  }

  /** Pilgrim/booking links must resolve inside the caller's tenant. */
  private async assertVisaLinks(tenantId: string, dto: { pilgrimId?: unknown; bookingId?: unknown }) {
    await assertOwnedIfPresent(this.prisma.pilgrim, dto.pilgrimId, tenantId, 'Pilgrim', { deletedAt: null });
    await assertOwnedIfPresent(this.prisma.booking, dto.bookingId, tenantId, 'Booking');
  }

  /** operatorId: the caller's own organization, or an ACTIVE operator organization (read-only link). */
  private async resolveOperatorId(tenantId: string, operatorId: unknown): Promise<string | null> {
    if (operatorId === undefined || operatorId === null || operatorId === '') return null;
    const id = requireId(operatorId, 'Operator');
    if (id === tenantId) return id;
    const op = await this.prisma.tenant.findFirst({
      where: { id, status: 'ACTIVE' as any, type: { in: OPERATOR_TENANT_TYPES as any } },
      select: { id: true },
    });
    if (!op) throw new NotFoundException('Operator not found');
    return op.id;
  }

  async createVisa(tenantId: string, dto: any, createdBy?: string) {
    await this.assertVisaLinks(tenantId, dto);
    const operatorId = await this.resolveOperatorId(tenantId, dto.operatorId);
    const status = dto.status ?? 'NOT_STARTED';
    if (!['NOT_STARTED', 'DOCUMENTS_COLLECTING'].includes(status)) {
      throw new BadRequestException('A new visa application must start as NOT_STARTED or DOCUMENTS_COLLECTING');
    }
    // The applicant snapshot comes from the linked traveler record unless typed in.
    const pilgrim = dto.pilgrimId
      ? await this.prisma.pilgrim.findFirst({
          where: { id: dto.pilgrimId, tenantId },
          select: { firstNameEn: true, lastNameEn: true, firstNameAr: true, passportNumber: true, nationality: true },
        })
      : null;
    const applicantName = (dto.applicantName ?? '').trim() || pilgrimName(pilgrim);
    if (!applicantName) {
      throw new BadRequestException('Give the applicant\'s name or link a traveler record');
    }
    // A12-3: a generated number comes from the organization's own sequence. An
    // operator-supplied external number is kept exactly as entered.
    const appNo =
      dto.applicationNumber ??
      (await this.references.next(tenantId, 'VISA', async (ref) =>
        (await this.prisma.visaApplication.count({ where: { tenantId, applicationNumber: ref } })) > 0,
      ));
    const visa = await this.prisma.visaApplication.create({
      data: {
        tenantId,
        pilgrimId: dto.pilgrimId || null,
        bookingId: dto.bookingId || null,
        operatorId,
        regulatorySystem: (dto.regulatorySystem ?? dto.system ?? 'NUSUK_MASAR') as any,
        status: status as any,
        applicantName,
        applicantPassport: (dto.applicantPassport ?? dto.passportNumber ?? '').trim() || pilgrim?.passportNumber || null,
        applicantNationality: dto.applicantNationality ?? dto.nationality ?? pilgrim?.nationality ?? null,
        visaType: dto.visaType ?? dto.type,
        destinationCountry: dto.destinationCountry,
        serviceCountry: dto.serviceCountry,
        applicationNumber: appNo,
        requiredDocuments: dto.requiredDocuments ?? [],
        assignedOfficer: dto.assignedOfficer,
        expectedCompletionAt: dto.expectedCompletionAt ? new Date(dto.expectedCompletionAt) : undefined,
        priceCents: dto.priceCents != null ? BigInt(Math.round(Number(dto.priceCents))) : dto.price != null ? BigInt(Math.round(Number(dto.price) * 100)) : BigInt(0),
        currency: dto.currency ?? 'SAR',
        // Payment state belongs to the payments module; an application always starts unpaid.
        notes: dto.notes,
        // Whoever files a case says which papers there are, never that they were checked.
        documents: (dto.documents ?? []).map((d: LegacyVisaDocumentDto) => ({ ...d, status: d.url ? 'RECEIVED' : 'MISSING' })),
        timeline: [{ at: new Date().toISOString(), event: 'CREATED', to: status, by: createdBy ?? 'system' }],
        createdBy: createdBy && createdBy.length === 36 ? createdBy : null,
      },
    });
    return this.serialize(visa);
  }

  /**
   * Everything a regulator filing needs: who the applicant is, their passport and
   * nationality, the visa type — and no document still missing, rejected or expired.
   */
  private async assertReadyToSubmit(tenantId: string, visa: any) {
    const problems: string[] = [];
    const name = visa.applicantName || pilgrimName(visa.pilgrim);
    if (!name) problems.push('the applicant\'s name');
    if (!(visa.applicantPassport || visa.pilgrim?.passportNumber)) problems.push('the passport number');
    if (!(visa.applicantNationality || visa.pilgrim?.nationality)) problems.push('the nationality');
    if (!visa.visaType) problems.push('the visa type');
    const docs = await this.docs.list(tenantId, visa.id);
    const blocking = docs.filter((d: any) => BLOCKING_DOCUMENT_STATUSES.includes(d.effectiveStatus));
    const parts: string[] = [];
    if (problems.length) parts.push(`add ${problems.join(', ')}`);
    if (blocking.length) {
      parts.push(`resolve ${blocking.map((d: any) => `${d.name} (${String(d.effectiveStatus).toLowerCase()})`).join(', ')}`);
    }
    if (parts.length) throw new BadRequestException(`Before submitting: ${parts.join('; ')}`);
  }

  /**
   * The single place an application changes status: checks the move against
   * VISA_TRANSITIONS, stamps the server-owned fields, appends the timeline and
   * notifies the filer on decisions.
   */
  private async transition(tenantId: string, current: any, to: string, actor: VisaActor, extras: TransitionExtras = {}, fields: Record<string, unknown> = {}, version?: number) {
    assertVisaTransition(current.status, to);
    const now = new Date();
    const data: any = { ...fields, status: to as VisaStatus, ...NEXT_VERSION };
    if (to === 'SUBMITTED') data.submittedAt = now;
    if (to === 'APPROVED') {
      data.approvedAt = now;
      data.externalRef = extras.visaNumber;
      data.rejectedAt = null;
      data.rejectionReason = null;
      if (extras.expiresAt !== undefined) data.expiresAt = extras.expiresAt;
    }
    if (to === 'REJECTED') {
      data.rejectedAt = now;
      data.rejectionReason = extras.reason;
    }
    // The timeline is an append-only server log; clients cannot write it.
    const tl = Array.isArray(current.timeline) ? current.timeline : [];
    data.timeline = [...tl, {
      at: now.toISOString(),
      event: `STATUS_${to}`,
      from: current.status,
      to,
      by: actor.sub ?? 'system',
      ...(extras.visaNumber ? { visaNumber: extras.visaNumber } : {}),
      ...(extras.reason ? { note: extras.reason } : extras.note ? { note: extras.note } : {}),
    }];
    // Conditional: a decision made since `current` was read wins over this one.
    const moved = await this.prisma.visaApplication.updateMany({
      where: { id: current.id, tenantId, status: current.status, ...atVersion(version) },
      data,
    });
    if (!moved.count && version != null) throw changedMeanwhile('application');
    if (!moved.count) throw new ConflictException('This application changed meanwhile. Refresh and try again.');
    const visa = await this.prisma.visaApplication.findUniqueOrThrow({ where: { id: current.id } });
    await this.announceStatus(tenantId, visa, current.status, to, actor);
    return visa;
  }

  /**
   * Tells the filer and the traveler. The visa number and the reason stay on the application:
   * notices are read on shared screens, and the traveler hears the reason from their organizer.
   */
  private async announceStatus(tenantId: string, visa: any, from: string, to: string, actor: VisaActor) {
    const reference = visa.applicationNumber ?? visa.id.slice(0, 8);
    const notice = { actorUserId: actor.sub, type: 'VISA_STATUS' };
    await this.notifications.notifyMember(tenantId, visa.createdBy, 'visa:application:manage', {
      ...notice,
      title: to === 'APPROVED' ? 'Visa approved' : to === 'REJECTED' ? 'Visa rejected' : `Visa application ${to.toLowerCase().replace(/_/g, ' ')}`,
      body: `Application ${reference}. Open it to see the details.`,
      link: `/compliance/${visa.id}`,
    });
    const news = TRAVELER_VISA_NEWS[to];
    // Starting to collect documents is no news; being sent back to it after submitting is.
    if (!news || (to === 'DOCUMENTS_COLLECTING' && from === 'NOT_STARTED')) return;
    await this.notifications.notifyLinkedTravelers(tenantId, [visa.pilgrimId], { ...notice, ...news, link: '/travel-plan' });
  }

  async updateVisa(tenantId: string, id: string, dto: any, actor: VisaActor = {}) {
    const current: any = await this.findVisaById(tenantId, id);
    if (VISA_TERMINAL_STATUSES.includes(current.status)) {
      const changed = Object.entries(dto).filter(([k, v]) => v !== undefined && k !== 'notes' && k !== 'rowVersion').map(([k]) => k);
      if (changed.length) throw new ConflictException(`This application is ${current.status}; only its notes can still change`);
    }
    assertVersion(current, dto.rowVersion, 'application');
    await this.assertVisaLinks(tenantId, dto);
    const data: any = {};
    if (dto.pilgrimId !== undefined) data.pilgrimId = dto.pilgrimId || null;
    if (dto.bookingId !== undefined) data.bookingId = dto.bookingId || null;
    for (const k of ['applicantName', 'applicantPassport', 'applicantNationality', 'visaType', 'destinationCountry', 'serviceCountry', 'applicationNumber', 'requiredDocuments', 'assignedOfficer', 'notes']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.type !== undefined) data.visaType = dto.type;
    if (dto.regulatorySystem !== undefined) data.regulatorySystem = dto.regulatorySystem;
    if (dto.priceCents !== undefined) data.priceCents = BigInt(Math.round(Number(dto.priceCents)));
    if (dto.price !== undefined) data.priceCents = BigInt(Math.round(Number(dto.price) * 100));
    if (data.priceCents !== undefined && data.priceCents < BigInt(0)) {
      throw new BadRequestException('Price must not be negative');
    }
    if (dto.currency !== undefined) data.currency = dto.currency;
    if (dto.expectedCompletionAt !== undefined) data.expectedCompletionAt = dto.expectedCompletionAt ? new Date(dto.expectedCompletionAt) : null;
    if (dto.externalRef !== undefined && dto.externalRef !== current.externalRef) {
      if (!actor.canManage) throw new ForbiddenException('Changing the visa number / regulator reference requires visa:application:manage');
      data.externalRef = dto.externalRef || null;
    }
    if (dto.expiresAt !== undefined) {
      if (current.status !== 'APPROVED' && dto.status !== 'EXPIRED') {
        throw new BadRequestException('The visa expiry date is recorded once the visa is approved');
      }
      data.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    }

    if (dto.status && dto.status !== current.status) {
      if (VISA_DECISION_STATUSES.includes(dto.status)) {
        if (!actor.canManage) throw new ForbiddenException('Approving or rejecting a visa application requires visa:application:manage');
        throw new BadRequestException('Use the approve or reject action: approval records the visa number, rejection records the reason');
      }
      if (dto.status === 'SUBMITTED') await this.assertReadyToSubmit(tenantId, { ...current, ...data });
      else if (!VISA_EDIT_STATUSES.includes(dto.status) && dto.status !== 'CANCELLED') {
        throw new BadRequestException(`Status ${dto.status} cannot be set from the edit form`);
      }
      // Expired is final, so not on a visa that is still valid. A wrong date is corrected first.
      const validUntil: Date | null = data.expiresAt !== undefined ? data.expiresAt : current.expiresAt;
      if (dto.status === 'EXPIRED' && validUntil && calendarDay(validUntil) >= saudiToday()) {
        throw new ConflictException(`This visa is valid until ${calendarDay(validUntil).toISOString().slice(0, 10)}, so it has not expired yet`);
      }
      return this.serialize(await this.transition(tenantId, current, dto.status, actor, {}, data, dto.rowVersion));
    }
    if (!Object.keys(data).length) return this.serialize(current);
    const saved = await this.prisma.visaApplication.updateMany({
      where: { id: current.id, tenantId, ...atVersion(dto.rowVersion) },
      data: { ...data, ...NEXT_VERSION },
    });
    if (!saved.count) throw changedMeanwhile('application');
    return this.serialize(await this.prisma.visaApplication.findUniqueOrThrow({ where: { id: current.id } }));
  }

  /** Cancels (withdraws) an application. The record and its history stay. */
  async deleteVisa(tenantId: string, id: string, actor: VisaActor = {}) {
    const current = await this.findVisaById(tenantId, id);
    return this.serialize(await this.transition(tenantId, current, 'CANCELLED', actor));
  }

  async submitVisa(tenantId: string, id: string, actor: VisaActor = {}) {
    const current: any = await this.findVisaById(tenantId, id);
    assertVisaTransition(current.status, 'SUBMITTED');
    await this.assertReadyToSubmit(tenantId, current);
    return this.serialize(await this.transition(tenantId, current, 'SUBMITTED', actor));
  }

  async approveVisa(tenantId: string, id: string, body: { visaNumber?: string; expiresAt?: string }, actor: VisaActor = {}) {
    const current = await this.findVisaById(tenantId, id);
    const visaNumber = (body?.visaNumber ?? '').trim();
    if (!visaNumber) throw new BadRequestException('The issued visa number is required to approve an application');
    const expiresAt = body?.expiresAt ? new Date(body.expiresAt) : undefined;
    if (expiresAt && expiresAt.getTime() < Date.now()) throw new BadRequestException('The visa expiry date must be in the future');
    return this.serialize(await this.transition(tenantId, current, 'APPROVED', actor, { visaNumber, expiresAt }));
  }

  async rejectVisa(tenantId: string, id: string, reason: string, actor: VisaActor = {}) {
    const current = await this.findVisaById(tenantId, id);
    const clean = (reason ?? '').trim();
    if (clean.length < 3) throw new BadRequestException('A rejection reason of at least 3 characters is required');
    return this.serialize(await this.transition(tenantId, current, 'REJECTED', actor, { reason: clean }));
  }

  async findSubmissions(tenantId: string) {
    return this.prisma.regulatorySubmission.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } });
  }

  async createSubmission(tenantId: string, dto: any) {
    // Every pilgrim in a regulator batch must be a live pilgrim of this tenant.
    const pilgrimIds: string[] = Array.isArray(dto.pilgrimIds) ? [...new Set<string>(dto.pilgrimIds)] : [];
    await assertAllOwned(this.prisma.pilgrim, pilgrimIds, tenantId, 'Pilgrim', { deletedAt: null });
    return this.prisma.regulatorySubmission.create({
      data: {
        tenantId,
        regulatorySystem: dto.regulatorySystem as any,
        batchRef: dto.batchRef ?? `BATCH-${Date.now().toString(36).toUpperCase()}`,
        pilgrimIds,
        submittedAt: new Date(),
        requestPayload: dto.payload ?? {},
      },
    });
  }

  // ── Stats ──────────────────────────────────────────────────────────────
  async getStats(tenantId: string) {
    const rows = await this.prisma.visaApplication.groupBy({ by: ['status'], where: { tenantId }, _count: true });
    const byStatus: Record<string, number> = Object.fromEntries(Object.values(VisaStatus).map((s) => [s, 0]));
    rows.forEach((r) => { byStatus[r.status] = r._count; });
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const decided = byStatus.APPROVED + byStatus.REJECTED;
    return {
      total,
      byStatus,
      decided,
      /** Share of decided applications that were approved (0–1). */
      successRate: decided > 0 ? byStatus.APPROVED / decided : 0,
    };
  }

  /** Rich dashboard stats for the Visa Agency role. */
  async getDashboardStats(tenantId: string) {
    const base = await this.getStats(tenantId);
    // What was booked, not what was paid: no payment is linked to visa applications (F13) —
    // service fees are billed as Finance invoices.
    const [booked, recentActivity] = await Promise.all([
      this.prisma.visaApplication.groupBy({
        by: ['currency'],
        where: { tenantId, status: { notIn: ['CANCELLED', 'REJECTED'] } },
        _sum: { priceCents: true },
        _count: { _all: true },
      }),
      this.prisma.visaApplication.findMany({
        where: { tenantId },
        select: { id: true, applicationNumber: true, applicantName: true, status: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
    ]);

    const [openServiceRequests, openTickets, documentsToReview] = await Promise.all([
      // Marketplace demand an agency can answer: open VISA requests from travelers
      // (they live in the travelers' organization, not this one).
      this.prisma.marketplaceRequest.count({
        where: { serviceType: 'VISA', status: { in: ['OPEN', 'IN_NEGOTIATION'] } },
      }),
      this.prisma.visaServiceRequest.count({
        where: { tenantId, status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER', 'ESCALATED'] } },
      }),
      this.prisma.visaDocument.count({ where: { tenantId, status: 'RECEIVED' } }),
    ]);
    const bookedValue = leadingTotal(booked.map((g) => ({ currency: g.currency, cents: g._sum.priceCents, count: g._count._all })));
    const vendor = await this.prisma.vendor.findFirst({ where: { tenantId } });
    const activeListings = vendor
      ? await this.prisma.listing.count({ where: { vendorId: vendor.id, isActive: true, type: 'visa_service' } })
      : 0;

    return {
      ...base,
      newRequests: base.byStatus.NOT_STARTED ?? 0,
      bookedValue: bookedValue.main,
      otherBookedValue: bookedValue.others,
      currency: bookedValue.main.currency,
      openServiceRequests,
      openTickets,
      documentsToReview,
      activeListings,
      recentActivity,
    };
  }
}
