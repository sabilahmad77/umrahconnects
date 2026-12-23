import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toCsv } from '../../common/csv';
import { expiringRecords } from '../reminders/expiring-records';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { Principal } from '../auth/principal';
import { CreatePilgrimDto } from './dto/create-pilgrim.dto';
import { UpdatePilgrimDto } from './dto/update-pilgrim.dto';
import { QueryPilgrimDto } from './dto/query-pilgrim.dto';
import { presentTravelerDocument } from './traveler-documents.service';
import { assertOwnedIfPresent } from '../../common/tenant-scope';
import { addBookingTraveler } from '../bookings/booking-changes';
import { NotificationsService } from '../notifications/notifications.service';
import { calendarDay, saudiToday } from '../../common/dates';
import { atVersion, changedMeanwhile, NEXT_VERSION } from '../../common/edit-version';

function assertBorn(dateOfBirth?: string | null) {
  if (dateOfBirth && calendarDay(dateOfBirth) > saudiToday()) {
    throw new BadRequestException('The date of birth cannot be in the future');
  }
}

@Injectable()
export class PilgrimsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The organization's pilgrims a list query matches; the list and the export share it. */
  private listWhere(tenantId: string, { search, status, tags, archived, ids }: QueryPilgrimDto): Prisma.PilgrimWhereInput {
    const where: Prisma.PilgrimWhereInput = archived === 'true'
      ? { tenantId, deletedAt: { not: null }, erasedAt: null }
      : { tenantId, deletedAt: null };
    // Every word must be somewhere on the record, so a first and last name together find the person.
    const words = (search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 10);
    if (words.length) {
      where.AND = words.map((word) => {
        const match = { contains: word.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const };
        return {
          OR: [
            { firstNameEn: match },
            { lastNameEn: match },
            { firstNameAr: match },
            { lastNameAr: match },
            { passportNumber: match },
            { phone: match },
            { email: match },
          ],
        };
      });
    }
    if (ids) where.id = { in: ids };
    if (status) where.status = status;
    if (tags?.length) where.tags = { hasSome: tags };
    return where;
  }

  async findAll(tenantId: string, query: QueryPilgrimDto) {
    const { page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;
    const listed = this.listWhere(tenantId, query);
    const soon = query.expiring && (await expiringRecords(this.prisma, 'PASSPORT', tenantId, saudiToday())).map((r) => r.id);
    const where = soon ? { AND: [listed, { id: { in: soon } }] } : listed;

    const [items, total] = await Promise.all([
      this.prisma.pilgrim.findMany({
        where,
        skip,
        take: limit,
        orderBy: soon ? [{ passportExpiry: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          familyGroup: true,
        },
      }),
      this.prisma.pilgrim.count({ where }),
    ]);

    const normalized = items.map((p: any) => ({ ...p, lifetimeSpend: Number(p.lifetimeSpend ?? 0) }));
    return { items: normalized, total, page, limit };
  }

  async findOne(tenantId: string, id: string) {
    const pilgrim = await this.prisma.pilgrim.findFirst({
      where: { id, tenantId, deletedAt: null },
      include: {
        documents: { orderBy: { createdAt: 'desc' } },
        familyGroup: true,
      },
    });

    if (!pilgrim) {
      throw new NotFoundException(`Pilgrim ${id} not found`);
    }

    // Fetch related bookings separately
    const bookings = await this.prisma.booking.findMany({
      where: { tenantId, pilgrims: { some: { pilgrimId: id } } },
      include: { package: { select: { id: true, name: true, tripType: true } } },
      take: 5,
    });

    // Fetch visa applications separately
    const visaApplications = await this.prisma.visaApplication.findMany({
      where: { tenantId, pilgrimId: id },
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: { id: true, status: true, regulatorySystem: true, externalRef: true, approvedAt: true },
    });

    return {
      ...pilgrim,
      documents: pilgrim.documents.map(presentTravelerDocument),
      lifetimeSpend: Number((pilgrim as any).lifetimeSpend ?? 0),
      bookings,
      visaApplications,
    };
  }

  async create(tenantId: string, dto: CreatePilgrimDto, createdBy: string | null) {
    await assertOwnedIfPresent(this.prisma.familyGroup, dto.familyGroupId, tenantId, 'Family group');
    await this.assertMahram(tenantId, dto.mahramId);
    assertBorn(dto.dateOfBirth);
    return this.withPassport(tenantId, dto.passportNumber, null, (tx) => tx.pilgrim.create({
      data: {
        tenantId,
        createdBy,
        status: (dto.status as any) ?? 'LEAD',
        firstNameEn: dto.firstName,
        lastNameEn: dto.lastName,
        firstNameAr: dto.firstNameAr,
        lastNameAr: dto.lastNameAr,
        // Whatever is not known yet stays empty: these go on visa applications.
        gender: dto.gender,
        phone: dto.phone,
        email: dto.email,
        passportNumber: dto.passportNumber,
        passportExpiry: dto.passportExpiry ? calendarDay(dto.passportExpiry) : undefined,
        nationality: dto.nationality,
        dateOfBirth: dto.dateOfBirth ? calendarDay(dto.dateOfBirth) : undefined,
        mahramId: dto.mahramId,
        address: dto.address,
        familyGroupId: dto.familyGroupId,
        notes: dto.notes,
        tags: dto.tags ?? [],
      },
    }));
  }

  async update(tenantId: string, id: string, dto: UpdatePilgrimDto) {
    const current = await this.findOne(tenantId, id);
    assertBorn(dto.dateOfBirth);
    const data: any = { ...NEXT_VERSION };
    if ((dto as any).firstName !== undefined) data.firstNameEn = (dto as any).firstName;
    if ((dto as any).lastName !== undefined) data.lastNameEn = (dto as any).lastName;
    if (dto.firstNameAr !== undefined) data.firstNameAr = dto.firstNameAr;
    if (dto.lastNameAr !== undefined) data.lastNameAr = dto.lastNameAr;
    if (dto.passportNumber !== undefined) data.passportNumber = dto.passportNumber;
    // Null clears a value.
    if (dto.passportExpiry !== undefined) data.passportExpiry = dto.passportExpiry ? calendarDay(dto.passportExpiry) : null;
    if (dto.dateOfBirth !== undefined) data.dateOfBirth = dto.dateOfBirth ? calendarDay(dto.dateOfBirth) : null;
    if (dto.nationality !== undefined) data.nationality = dto.nationality || null;
    if (dto.gender !== undefined) data.gender = dto.gender;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.mahramId !== undefined) {
      if (dto.mahramId === id) throw new BadRequestException('A traveler cannot be their own mahram');
      await this.assertMahram(tenantId, dto.mahramId);
      data.mahramId = dto.mahramId || null;
    }
    if (dto.phone !== undefined) data.phone = dto.phone;
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.notes !== undefined) data.notes = dto.notes;
    if (dto.tags !== undefined) data.tags = dto.tags;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.familyGroupId !== undefined) {
      await assertOwnedIfPresent(this.prisma.familyGroup, dto.familyGroupId, tenantId, 'Family group');
      data.familyGroupId = dto.familyGroupId || null;
    }
    // Records that already share a number stay editable; only a new number is checked.
    const newNumber = dto.passportNumber !== current.passportNumber ? dto.passportNumber : null;
    return this.withPassport(tenantId, newNumber, id, async (tx) => {
      const saved = await tx.pilgrim.updateMany({ where: { id, tenantId, ...atVersion(dto.rowVersion) }, data });
      if (!saved.count) throw changedMeanwhile('traveler');
      return tx.pilgrim.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * A passport belongs to one person, so a second record with its number is the same traveler
   * entered twice. The lock makes simultaneous saves of one number wait for each other.
   */
  private withPassport<T>(tenantId: string, passportNumber: string | null | undefined, ownId: string | null, save: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const number = passportNumber?.trim();
    if (!number) return save(this.prisma);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`passport:${tenantId}:${number.toUpperCase()}`}, 0))`;
      const taken = await tx.pilgrim.findFirst({
        where: {
          tenantId, deletedAt: null, ...(ownId ? { id: { not: ownId } } : {}),
          passportNumber: { equals: number.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' },
        },
        select: { firstNameEn: true, lastNameEn: true },
      });
      if (taken) {
        const name = [taken.firstNameEn, taken.lastNameEn].filter(Boolean).join(' ') || 'another traveler';
        throw new ConflictException(`This passport number is already saved for ${name}`);
      }
      return save(tx);
    });
  }

  /** The mahram is another traveler record of the same organization. */
  private assertMahram(tenantId: string, mahramId?: string | null) {
    return assertOwnedIfPresent(this.prisma.pilgrim, mahramId, tenantId, 'Mahram', { deletedAt: null });
  }

  // ── Assignment helpers ──────────────────────────────────────────────
  async assignToFamilyGroup(tenantId: string, id: string, familyGroupId: string | null) {
    await this.findOne(tenantId, id);
    await assertOwnedIfPresent(this.prisma.familyGroup, familyGroupId, tenantId, 'Family group');
    return this.prisma.pilgrim.update({ where: { id }, data: { familyGroupId: familyGroupId || null } });
  }

  /**
   * Attach the pilgrim to an existing booking (or create one with the given package).
   * Returns the booking + bookingPilgrim record.
   */
  async assignToBooking(tenantId: string, pilgrimId: string, bookingId: string, actorUserId?: string) {
    return addBookingTraveler(this.prisma, this.notifications, tenantId, bookingId, pilgrimId, actorUserId);
  }

  async remove(tenantId: string, id: string) {
    await this.findOne(tenantId, id);

    return this.prisma.pilgrim.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  /**
   * Every pilgrim the list filters match, as a spreadsheet. Medical notes and national ids are left
   * out: they do not belong in a file that travels. The download is recorded in the audit trail.
   */
  async exportCsv(tenantId: string, query: QueryPilgrimDto, actor: Principal) {
    const rows = await this.prisma.pilgrim.findMany({
      where: this.listWhere(tenantId, query),
      orderBy: { createdAt: 'desc' },
      include: { familyGroup: { select: { name: true } } },
    });
    await this.audit.log({
      tenantId, actorId: actor.sub, actorEmail: actor.email ?? undefined, action: 'DATA_EXPORT',
      namespace: 'crm', resource: 'pilgrim', resourceId: 'export',
      metadata: { rows: rows.length, status: query.status, filtered: !!(query.search || query.tags?.length) },
    });
    const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? '';
    return toCsv([
      ['First name', 'Last name', 'First name (Arabic)', 'Last name (Arabic)', 'Status', 'Gender', 'Date of birth',
        'Nationality', 'Passport number', 'Passport expiry', 'Email', 'Phone', 'WhatsApp', 'City', 'Country', 'Family group', 'Added'],
      ...rows.map((p) => [
        p.firstNameEn, p.lastNameEn, p.firstNameAr, p.lastNameAr, p.status, p.gender, day(p.dateOfBirth),
        p.nationality, p.passportNumber, day(p.passportExpiry), p.email, p.phone, p.whatsapp, p.city, p.country,
        p.familyGroup?.name, day(p.createdAt),
      ]),
    ]);
  }

  async getStats(tenantId: string) {
    const statuses = [
      'LEAD',
      'PROSPECT',
      'BOOKED',
      'DOCUMENTS_PENDING',
      'VISA_PENDING',
      'VISA_APPROVED',
      'VISA_REJECTED',
      'TRAVELING',
      'IN_KINGDOM',
      'RETURNED',
      'CANCELLED',
    ];

    const counts = await this.prisma.pilgrim.groupBy({
      by: ['status'],
      where: { tenantId, deletedAt: null },
      _count: { _all: true },
    });
    const result: Record<string, number> = Object.fromEntries(statuses.map((status) => [status, 0]));
    let total = 0;
    for (const row of counts) {
      total += row._count._all;
      if (row.status in result) result[row.status] = row._count._all;
    }

    return { byStatus: result, total };
  }
}
