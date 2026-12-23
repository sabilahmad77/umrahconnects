import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { BookingStatus, Prisma, VisaRequestStatus, VisaStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { Principal } from '../auth/principal';
import { StorageService } from '../storage/storage.service';
import { travelerFolder } from './traveler-documents.service';

const FINISHED_BOOKINGS: BookingStatus[] = ['COMPLETED', 'CANCELLED', 'REFUNDED'];
const OPEN_VISA_CASES: VisaStatus[] = ['NOT_STARTED', 'DOCUMENTS_COLLECTING', 'SUBMITTED', 'UNDER_REVIEW'];
const FINISHED_REQUESTS: VisaRequestStatus[] = ['RESOLVED', 'CLOSED'];
const REMOVED = 'Removed with the traveler record';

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

  async erase(actor: Principal, id: string) {
    const tenantId = actor.tenantId;
    const counts = await this.prisma.$transaction(async (tx) => {
      // Claims the row first: a restore or a second erase waits here and then finds nothing to do.
      const claimed = await tx.pilgrim.updateMany({
        where: { id, tenantId, deletedAt: { not: null }, erasedAt: null },
        data: { ...ERASED_FIELDS, erasedAt: new Date() },
      });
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

      await tx.visaDocument.deleteMany({ where: { tenantId, applicationId: { in: caseIds } } });
      for (const c of cases) {
        await tx.visaApplication.update({
          where: { id: c.id },
          data: {
            applicantName: 'Deleted traveler', applicantPassport: null, applicantNationality: null,
            externalRef: null, regulatorData: Prisma.DbNull, rejectionCode: null, rejectionReason: null,
            riskScore: null, notes: null, documents: [], timeline: withoutDetails(c.timeline),
          },
        });
      }

      await tx.visaServiceRequest.updateMany({
        where: { id: { in: requestIds } },
        data: {
          subject: REMOVED, description: null, requesterName: null, requesterEmail: null, requesterPhone: null,
          requesterId: null, escalationReason: null, resolution: null,
        },
      });
      await tx.visaServiceRequestNote.deleteMany({ where: { requestId: { in: requestIds } } });
      await tx.visaServiceRequestEvent.updateMany({ where: { requestId: { in: requestIds } }, data: { message: REMOVED, metadata: {} } });

      // Notices to colleagues quote the person's name or the text of the request.
      await tx.notification.deleteMany({
        where: {
          OR: [
            { link: { startsWith: `/pilgrims/${id}` } },
            ...caseIds.map((c) => ({ link: { startsWith: `/compliance/${c}` } })),
            ...requestIds.map((r) => ({ link: { startsWith: `/visa-requests/${r}` } })),
          ],
        },
      });

      // Last: files cannot be rolled back. If one stays behind the record stays too, to try again.
      let files = 0;
      for (const folder of [travelerFolder(id), ...caseIds.map((c) => `visa-documents/${c}`)]) {
        const { removed, failed } = await this.storage.removePrivateFolder(folder);
        if (failed) {
          throw new ServiceUnavailableException('Some stored documents could not be deleted, so the record was kept. Try again later.');
        }
        files += removed;
      }
      return { visaCases: caseIds.length, visaRequests: requestIds.length, filesRemoved: files };
    }, { timeout: 60_000 });

    await this.record(actor, id, 'DELETE', { erased: true, ...counts });
    return { id, erased: true, ...counts };
  }

  private async assertNothingOpen(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const [bookings, cases, requests] = await Promise.all([
      tx.booking.count({ where: { tenantId, status: { notIn: FINISHED_BOOKINGS }, pilgrims: { some: { pilgrimId: id } } } }),
      tx.visaApplication.count({ where: { tenantId, pilgrimId: id, status: { in: OPEN_VISA_CASES } } }),
      tx.visaServiceRequest.count({ where: { tenantId, pilgrimId: id, status: { notIn: FINISHED_REQUESTS } } }),
    ]);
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
  private record(actor: Principal, id: string, action: 'UPDATE' | 'DELETE', metadata: Record<string, unknown>) {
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
