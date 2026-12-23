import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { BookingStatus, Prisma, VisaRequestStatus, VisaStatus } from '@prisma/client';
import { NEXT_VERSION } from '../../common/edit-version';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { Principal } from '../auth/principal';
import { StorageService } from '../storage/storage.service';
import { travelerFolder } from './traveler-documents.service';

export const FINISHED_BOOKINGS: BookingStatus[] = ['COMPLETED', 'CANCELLED', 'REFUNDED'];
const OPEN_VISA_CASES: VisaStatus[] = ['NOT_STARTED', 'DOCUMENTS_COLLECTING', 'SUBMITTED', 'UNDER_REVIEW'];
export const FINISHED_REQUESTS: VisaRequestStatus[] = ['RESOLVED', 'CLOSED'];
const visaFolder = (caseId: string) => `visa-documents/${caseId}`;
const REMOVED = 'Removed with the traveler record';
const ERASED_APPLICANT = 'Deleted traveler';

/** Who erases: a person, or the clean-up job, which has no user id. */
export type ErasureActor = Pick<Principal, 'tenantId' | 'email'> & { sub?: string };

/** Every field of a traveler record that says something about the person. */
const ERASED_FIELDS = {
  firstNameEn: 'Deleted', lastNameEn: 'traveler', firstNameAr: null, lastNameAr: null,
  gender: null, dateOfBirth: null, nationality: null,
  email: null, phone: null, whatsapp: null, address: null, city: null, country: null, preferredLanguage: 'en',
  passportNumber: null, passportExpiry: null, passportCountry: null, nationalId: null,
  hasDisability: false, needsWheelchair: false, medicalNotes: null, vaccinated: false, vaccinationRecords: [],
  source: null, notes: null, tags: [], familyGroupId: null, mahramId: null,
} satisfies Prisma.PilgrimUncheckedUpdateInput;

/**
 * What happens to a traveler record after it was archived: it comes back, or it is erased.
 *
 * Erasing cannot be undone. It clears the record itself and everything about the person in the
 * organization's visa cases, their files, visa requests and incidents. The emptied rows stay, so
 * passenger counts and money still add up; invoices keep the name they were issued to.
 */
@Injectable()
export class TravelerErasureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async restore(actor: Principal, id: string) {
    const { count } = await this.prisma.pilgrim.updateMany({
      where: { id, tenantId: actor.tenantId, deletedAt: { not: null }, erasedAt: null },
      data: { deletedAt: null },
    });
    if (!count) throw new NotFoundException('There is no archived traveler record to restore');
    await this.record(actor, id, 'UPDATE', { restored: true });
    return { id, restored: true };
  }

  /**
   * `archivedBefore` narrows it to records archived by then; `alsoActive` takes a record that was
   * never archived, for an organization that nobody is left in.
   */
  async erase(actor: ErasureActor, id: string, only: { archivedBefore?: Date; alsoActive?: true } = {}) {
    const tenantId = actor.tenantId;
    const counts = await this.prisma.$transaction(async (tx) => {
      // Claims the row first: a restore or a second erase waits here and then finds nothing to do.
      const claimed = await tx.pilgrim.updateMany({
        where: { id, tenantId, erasedAt: null, ...(only.alsoActive ? {} : { deletedAt: { not: null, lt: only.archivedBefore } }) },
        data: { ...ERASED_FIELDS, erasedAt: new Date() },
      });
      if (only.alsoActive) await tx.pilgrim.updateMany({ where: { id, tenantId, deletedAt: null }, data: { deletedAt: new Date() } });
      if (!claimed.count) throw new NotFoundException('Archive the traveler record before deleting it permanently');
      await this.assertNothingOpen(tx, tenantId, id);

      const cases = await tx.visaApplication.findMany({ where: { tenantId, pilgrimId: id }, select: { id: true, timeline: true } });
      const caseIds = cases.map((c) => c.id);
      const requests = await tx.visaServiceRequest.findMany({
        where: { tenantId, OR: [{ pilgrimId: id }, { visaApplicationId: { in: caseIds } }] }, select: { id: true },
      });
      const requestIds = requests.map((r) => r.id);

      await tx.pilgrimDocument.deleteMany({ where: { tenantId, pilgrimId: id } });
      await tx.pilgrimAccountLink.deleteMany({ where: { tenantId, pilgrimId: id } });
      await tx.pilgrim.updateMany({ where: { tenantId, mahramId: id }, data: { mahramId: null } });
      await tx.familyGroup.updateMany({ where: { tenantId, leadPilgrimId: id }, data: { leadPilgrimId: null } });
      await tx.bookingPilgrim.updateMany({ where: { tenantId, pilgrimId: id }, data: { mealPref: null, specialReqs: null } });
      await tx.incident.updateMany({
        where: { tenantId, pilgrimId: id }, data: { description: REMOVED, resolution: null, location: null, pilgrimId: null },
      });
      await tx.regulatorySubmission.updateMany({
        where: { tenantId, pilgrimIds: { has: id } },
        data: { requestPayload: {}, responsePayload: Prisma.DbNull, errorDetails: Prisma.DbNull },
      });

      await this.clearCases(tx, tenantId, cases);
      await this.clearRequests(tx, requestIds);

      await this.clearNotices(tx, caseIds, requestIds, id);
      const files = await this.removeFiles([travelerFolder(id), ...caseIds.map(visaFolder)]);
      return { visaCases: caseIds.length, visaRequests: requestIds.length, filesRemoved: files };
    }, { timeout: 60_000 });

    await this.record(actor, id, 'DELETE', { erased: true, ...counts });
    return { id, erased: true, ...counts };
  }

  /**
   * A visa case or visa request of somebody who has no traveler record: visa companies enter the
   * applicant on the case itself. Used when nobody is left in the organization.
   */
  async eraseWithoutRecord(actor: ErasureActor, kind: 'visa_application' | 'visa_service_request', id: string) {
    const tenantId = actor.tenantId;
    const counts = await this.prisma.$transaction(async (tx) => {
      const cases = kind === 'visa_application'
        ? await tx.visaApplication.findMany({ where: { id, tenantId, pilgrimId: null }, select: { id: true, status: true, timeline: true } })
        : [];
      if (kind === 'visa_application' && !cases.length) throw new NotFoundException('There is no such visa case without a traveler record');
      const requests = await tx.visaServiceRequest.findMany({
        where: kind === 'visa_application' ? { tenantId, visaApplicationId: id } : { id, tenantId, pilgrimId: null, visaApplicationId: null },
        select: { id: true, status: true },
      });
      if (cases.some((c) => OPEN_VISA_CASES.includes(c.status)) || requests.some((r) => !FINISHED_REQUESTS.includes(r.status))) {
        throw new ConflictException({ code: 'TRAVELER_HAS_OPEN_WORK', message: 'This visa case or request is still open.' });
      }
      const requestIds = requests.map((r) => r.id);
      await this.clearCases(tx, tenantId, cases);
      await this.clearRequests(tx, requestIds);
      await this.clearNotices(tx, cases.map((c) => c.id), requestIds);
      const filesRemoved = await this.removeFiles(cases.map((c) => visaFolder(c.id)));
      return { visaCases: cases.length, visaRequests: requestIds.length, filesRemoved };
    }, { timeout: 60_000 });
    await this.audit.log({
      tenantId, actorId: actor.sub, actorEmail: actor.email ?? undefined, action: 'DELETE', namespace: 'visa', resource: kind, resourceId: id,
      metadata: { erased: true, ...counts },
    });
    return counts;
  }

  /** Visa cases and requests of an organization that still name somebody without a traveler record. */
  async withoutRecord(tenantId: string) {
    const [cases, requests] = await Promise.all([
      this.prisma.visaApplication.findMany({
        where: { tenantId, pilgrimId: null, OR: [{ applicantName: null }, { applicantName: { not: ERASED_APPLICANT } }] },
        select: { id: true, status: true }, orderBy: { id: 'asc' },
      }),
      this.prisma.visaServiceRequest.findMany({
        where: { tenantId, pilgrimId: null, visaApplicationId: null, subject: { not: REMOVED } },
        select: { id: true, status: true }, orderBy: { id: 'asc' },
      }),
    ]);
    const linked = await this.prisma.visaServiceRequest.findMany({
      where: { tenantId, visaApplicationId: { in: cases.map((c) => c.id) }, status: { notIn: FINISHED_REQUESTS } }, select: { visaApplicationId: true },
    });
    const waiting = new Set(linked.map((r) => r.visaApplicationId));
    return [
      ...cases.map((c) => ({ kind: 'visa_application' as const, id: c.id, open: OPEN_VISA_CASES.includes(c.status) || waiting.has(c.id) })),
      ...requests.map((r) => ({ kind: 'visa_service_request' as const, id: r.id, open: !FINISHED_REQUESTS.includes(r.status) })),
    ];
  }

  private async clearCases(tx: Prisma.TransactionClient, tenantId: string, cases: { id: string; timeline: Prisma.JsonValue }[]) {
    await tx.visaDocument.deleteMany({ where: { tenantId, applicationId: { in: cases.map((c) => c.id) } } });
    for (const c of cases) {
      await tx.visaApplication.update({
        where: { id: c.id },
        data: {
          applicantName: ERASED_APPLICANT, applicantPassport: null, applicantNationality: null,
          externalRef: null, regulatorData: Prisma.DbNull, rejectionCode: null, rejectionReason: null,
          riskScore: null, notes: null, documents: [], timeline: withoutDetails(c.timeline), ...NEXT_VERSION,
        },
      });
    }
  }

  private async clearRequests(tx: Prisma.TransactionClient, requestIds: string[]) {
    await tx.visaServiceRequest.updateMany({
      where: { id: { in: requestIds } },
      data: {
        subject: REMOVED, description: null, requesterName: null, requesterEmail: null, requesterPhone: null,
        requesterId: null, escalationReason: null, resolution: null,
      },
    });
    await tx.visaServiceRequestNote.deleteMany({ where: { requestId: { in: requestIds } } });
    await tx.visaServiceRequestEvent.updateMany({ where: { requestId: { in: requestIds } }, data: { message: REMOVED, metadata: {} } });
  }

  /** Notices to colleagues quote the person's name or the text of the request. */
  private async clearNotices(tx: Prisma.TransactionClient, caseIds: string[], requestIds: string[], travelerId?: string) {
    const links = [
      ...(travelerId ? [`/pilgrims/${travelerId}`] : []),
      ...caseIds.map((c) => `/compliance/${c}`),
      ...requestIds.map((r) => `/visa-requests/${r}`),
    ];
    await tx.notification.deleteMany({ where: { OR: links.map((link) => ({ link: { startsWith: link } })) } });
  }

  /** Last in a transaction: files cannot be rolled back. If one stays behind the record stays too, to try again. */
  private async removeFiles(folders: string[]): Promise<number> {
    let files = 0;
    for (const folder of folders) {
      const { removed, failed } = await this.storage.removePrivateFolder(folder);
      if (failed) {
        throw new ServiceUnavailableException('Some stored documents could not be deleted, so the record was kept. Try again later.');
      }
      files += removed;
    }
    return files;
  }

  /** How many bookings, visa cases and visa requests of this traveler are still open. */
  async openWork(tenantId: string, id: string, tx: Prisma.TransactionClient = this.prisma) {
    const [bookings, cases, requests] = await Promise.all([
      tx.booking.count({ where: { tenantId, status: { notIn: FINISHED_BOOKINGS }, pilgrims: { some: { pilgrimId: id } } } }),
      tx.visaApplication.count({ where: { tenantId, pilgrimId: id, status: { in: OPEN_VISA_CASES } } }),
      tx.visaServiceRequest.count({ where: { tenantId, pilgrimId: id, status: { notIn: FINISHED_REQUESTS } } }),
    ]);
    return { bookings, cases, requests };
  }

  private async assertNothingOpen(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const { bookings, cases, requests } = await this.openWork(tenantId, id, tx);
    const open = [
      bookings && `${bookings} ${bookings === 1 ? 'booking' : 'bookings'}`,
      cases && `${cases} visa ${cases === 1 ? 'application' : 'applications'}`,
      requests && `${requests} visa ${requests === 1 ? 'request' : 'requests'}`,
    ].filter(Boolean);
    if (open.length) {
      throw new ConflictException({
        code: 'TRAVELER_HAS_OPEN_WORK',
        message: `This traveler still has open work: ${open.join(', ')}. Complete or cancel it first.`,
      });
    }
  }

  /** The audit row says who did it and to which record, never whose record it was. */
  private record(actor: ErasureActor, id: string, action: 'UPDATE' | 'DELETE', metadata: Record<string, unknown>) {
    return this.audit.log({
      tenantId: actor.tenantId, actorId: actor.sub, actorEmail: actor.email ?? undefined,
      action, namespace: 'crm', resource: 'pilgrim', resourceId: id, metadata,
    });
  }
}

/** The steps and dates of a case without visa numbers and written notes. */
function withoutDetails(timeline: Prisma.JsonValue): Prisma.InputJsonValue {
  const steps = Array.isArray(timeline) ? (timeline as Prisma.JsonObject[]) : [];
  return steps.map(({ at, event, from, to, by }) => ({ at, event, from, to, by })) as Prisma.InputJsonValue;
}
