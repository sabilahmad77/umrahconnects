import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BOOKING_STATUS_TRANSITIONS,
  DERIVED_BOOKING_STATUSES,
  assertNoOpenDispute,
  derivedBookingStatus,
  liveCustomerInvoiceWhere,
  lockBookingMoney,
  moveBookingMoneyOntoInvoice,
} from './booking-money';
import { statusWords } from '../../common/display';
import { NotificationsService } from '../notifications/notifications.service';
import { PayActor, PaymentsService } from '../payments/payments.service';
import { assertAllOwned, findOwned, requireId } from '../../common/tenant-scope';
import { assertDateOrder, calendarDay, saudiToday } from '../../common/dates';
import { assertVersion, NEXT_VERSION } from '../../common/edit-version';
import { lockRows } from '../../common/row-lock';
import { SOLE_TRAVELER_FIELDS, soleTraveler } from '../travelers/invoice-access';
import { addBookingTraveler, announceListing, changeBooking } from './booking-changes';
import { bookingSeats, claimPackageSeats, seatsTaken } from './package-seats';
import { assertBookingOpen, moveBookingToGroup, releaseGroupPlace } from '../groups/group-enrolment';
import { ReferenceNumberService } from '../references/reference-number.service';

const BOOKING_STATUSES = [
  'DRAFT', 'CONFIRMED', 'PARTIALLY_PAID', 'FULLY_PAID', 'VISA_PROCESSING',
  'TRAVELING', 'COMPLETED', 'CANCELLED', 'REFUNDED',
] as const;
// Friendly aliases the UI / callers may send → canonical enum value
const BOOKING_STATUS_ALIASES: Record<string, string> = {
  ENQUIRY: 'DRAFT', INQUIRY: 'DRAFT', NEW: 'DRAFT', PENDING: 'DRAFT',
  QUOTATION: 'DRAFT', QUOTE: 'DRAFT', IN_TRAVEL: 'TRAVELING', DONE: 'COMPLETED',
  DEPOSIT_PAID: 'PARTIALLY_PAID', PAID: 'FULLY_PAID',
};
function normalizeBookingStatus(raw?: string): string {
  if (!raw) return 'DRAFT';
  const up = String(raw).toUpperCase().replace(/[\s-]+/g, '_');
  if ((BOOKING_STATUSES as readonly string[]).includes(up)) return up;
  if (BOOKING_STATUS_ALIASES[up]) return BOOKING_STATUS_ALIASES[up];
  throw new BadRequestException(`Invalid booking status "${raw}". Allowed: ${BOOKING_STATUSES.join(', ')}`);
}

/** What a package covers and leaves out, kept beside any older keys of the same JSON column. */
function packageIncludes(dto: { inclusions?: string[]; exclusions?: string[] }, current: unknown = {}) {
  if (dto.inclusions === undefined && dto.exclusions === undefined) return undefined;
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  return {
    ...base,
    ...(dto.inclusions !== undefined ? { inclusions: dto.inclusions } : {}),
    ...(dto.exclusions !== undefined ? { exclusions: dto.exclusions } : {}),
  };
}

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly payments: PaymentsService,
    private readonly references: ReferenceNumberService, // eng100-fx3
  ) {}

  private normalizeBigInt(obj: any): any {
    if (!obj) return obj;
    const result = { ...obj };
    for (const key of ['totalAmountCents', 'paidAmountCents', 'discountCents', 'taxCents', 'priceCents', 'basePriceCents']) {
      if (result[key] !== undefined) result[key] = Number(result[key]);
    }
    if (result.pilgrims) result.pilgrims = result.pilgrims.map((p: any) => ({ ...p, priceCents: p.priceCents ? Number(p.priceCents) : null }));
    return result;
  }

  // ── Bookings ──────────────────────────────────────────────────────────────────

  async findAll(tenantId: string, query: any) {
    const { status, packageId, search, dateFrom, dateTo, page = 1, limit = 20 } = query;
    const skip = (+page - 1) * +limit;
    const where: any = { tenantId };
    // Aliases (ENQUIRY, PENDING…) resolve to the stored enum instead of failing in the database.
    if (status) where.status = normalizeBookingStatus(status);
    if (packageId) where.packageId = packageId;
    // Trips that depart inside the range, both days included.
    if (dateFrom || dateTo) {
      where.departureDate = { ...(dateFrom ? { gte: calendarDay(dateFrom) } : {}), ...(dateTo ? { lte: calendarDay(dateTo) } : {}) };
    }
    if (search) {
      where.OR = [
        { bookingRef: { contains: search, mode: 'insensitive' } },
        { package: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }
    const [items, total] = await Promise.all([
      this.prisma.booking.findMany({
        where, skip, take: +limit, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          package: { select: { id: true, name: true, tripType: true } },
          pilgrims: { select: { id: true, pilgrimId: true } },
        },
      }),
      this.prisma.booking.count({ where }),
    ]);
    return { items: items.map(i => this.normalizeBigInt(i)), total, page: +page, limit: +limit, totalPages: Math.ceil(total / +limit) };
  }

  // Aliases used by controller
  findAllBookings = this.findAll.bind(this);

  async findOne(tenantId: string, id: string) {
    const booking = await this.prisma.booking.findFirst({
      where: { id, tenantId },
      include: { package: true, pilgrims: true },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    return this.normalizeBigInt(booking);
  }

  findOneBooking = this.findOne.bind(this);

  async create(tenantId: string, createdBy: string | null, dto: any) {
    // A12-3: the organization's next number, not five digits of Math.random()
    // against a platform-wide unique index.
    const bookingRef = await this.references.next(tenantId, 'UC', async (ref) =>
      (await this.prisma.booking.count({ where: { tenantId, bookingRef: ref } })) > 0,
    );
    // A supplied packageId must belong to the caller's tenant — never persist an
    // id we could not resolve (previously a failed lookup was ignored).
    const pkg = dto.packageId
      ? await findOwned<any>(this.prisma.package, dto.packageId, tenantId, 'Package', { deletedAt: null })
      : null;
    const pricePerPax = pkg ? Number(pkg.basePriceCents ?? 0) : 0;

    // Accept several shapes for pilgrim list — DTO uses `pilgrims[]`, callers
    // may also send `pilgrimIds[]`. Lead pilgrim is included automatically.
    const pilgrimIds: string[] = Array.isArray(dto.pilgrimIds)
      ? dto.pilgrimIds
      : Array.isArray(dto.pilgrims)
        ? dto.pilgrims.map((p: any) => p?.pilgrimId).filter(Boolean)
        : [];
    // `pilgrimId` is an accepted client alias for leadPilgrimId
    const leadId = dto.leadPilgrimId ?? dto.pilgrimId;
    if (leadId && !pilgrimIds.includes(leadId)) {
      pilgrimIds.unshift(leadId);
    }
    // Every pilgrim linked to the booking must be a live pilgrim of this tenant.
    await assertAllOwned(this.prisma.pilgrim, pilgrimIds, tenantId, 'Pilgrim', { deletedAt: null });
    const uniquePilgrimIds = [...new Set(pilgrimIds)];
    const pilgrimCount = Math.max(uniquePilgrimIds.length, dto.paxAdult ?? 1);
    // Children take a seat; infants travel on a lap.
    const travelerCount = bookingSeats((dto.paxAdult ?? 1) + (dto.paxChild ?? 0), uniquePilgrimIds.length);

    // Prefer the explicit totalAmount the caller passed, else compute from package
    const totalAmountCents = dto.totalAmount != null
      ? BigInt(Math.round(Number(dto.totalAmount) * 100))
      : dto.totalAmountCents != null
        ? BigInt(Math.round(Number(dto.totalAmountCents)))
        : BigInt(pricePerPax * pilgrimCount);
    const paidAmountCents = dto.depositAmount != null
      ? BigInt(Math.round(Number(dto.depositAmount) * 100))
      : BigInt(0);
    if (totalAmountCents < BigInt(0) || paidAmountCents < BigInt(0)) {
      throw new BadRequestException('Amounts must not be negative');
    }
    if (paidAmountCents > totalAmountCents) {
      throw new BadRequestException('depositAmount must not exceed the booking total');
    }
    assertDateOrder(dto.departureDate, dto.returnDate);

    // Empty-string createdBy was the cause of "INTERNAL_ERROR" (invalid UUID)
    const safeCreatedBy = createdBy && createdBy.length === 36 ? createdBy : null;

    // A deposit taken at creation moves the booking into its payment phase; the
    // paid statuses themselves are never chosen by the caller.
    const requested = normalizeBookingStatus(dto.status);
    const status = derivedBookingStatus(requested, paidAmountCents, totalAmountCents, paidAmountCents);

    const booking = await this.prisma.$transaction(async (tx) => {
      if (pkg) await claimPackageSeats(tx, tenantId, pkg.id, travelerCount);
      const created = await tx.booking.create({
        data: {
          tenantId,
          bookingRef,
          packageId: pkg ? pkg.id : null,
          travelerCount,
          createdBy: safeCreatedBy,
          status: status as any,
          currency: String(dto.currency ?? 'SAR').toUpperCase(),
          totalAmountCents,
          paidAmountCents,
          discountCents: BigInt(0),
          taxCents: BigInt(0),
          departureDate: dto.departureDate ? calendarDay(dto.departureDate) : undefined,
          returnDate: dto.returnDate ? calendarDay(dto.returnDate) : undefined,
          notes: dto.notes,
          pilgrims: uniquePilgrimIds.length > 0
            ? { create: uniquePilgrimIds.map((pilgrimId: string) => ({ tenantId, pilgrimId })) }
            : undefined,
        },
        include: { package: { select: { id: true, name: true } }, pilgrims: true },
      });
      // A paid amount always has a payment behind it, so it can be seen and refunded.
      if (paidAmountCents > BigInt(0)) {
        await tx.payment.create({
          data: {
            tenantId,
            bookingId: created.id,
            amountCents: paidAmountCents,
            currency: created.currency,
            gateway: 'booking_deposit',
            gatewayRef: bookingRef,
            status: 'COMPLETED',
            paidAt: new Date(),
            idempotencyKey: `deposit-${created.id}-${randomUUID()}`,
          },
        });
      }
      return created;
    });

    return this.normalizeBigInt(booking);
  }

  // createdBy is server-owned: never taken from the request body.
  createBooking(tenantId: string, dto: any, createdBy: string | null = null) {
    return this.create(tenantId, createdBy, dto);
  }

  async updateBooking(tenantId: string, id: string, dto: any, actorUserId?: string) {
    let datesMoved = false;
    const booking = await changeBooking(this.prisma, tenantId, id, async (tx, current) => {
      assertVersion(current, dto.rowVersion, 'booking');
      const data: any = { ...NEXT_VERSION };
      if (dto.notes !== undefined) data.notes = dto.notes;
      if (dto.departureDate) data.departureDate = calendarDay(dto.departureDate);
      if (dto.returnDate) data.returnDate = calendarDay(dto.returnDate);
      assertDateOrder(data.departureDate ?? current.departureDate, data.returnDate ?? current.returnDate);
      // Notes stay editable for good; the travel dates of a closed booking do not.
      if (data.departureDate || data.returnDate) assertBookingOpen(current.status);
      const listed = current.pilgrims.length;
      const seats = bookingSeats(current.travelerCount, listed);
      if (dto.travelerCount !== undefined && dto.travelerCount !== seats) {
        assertBookingOpen(current.status);
        if (dto.travelerCount < listed) {
          throw new ConflictException(`${listed} travelers are listed on this booking; remove a traveler first`);
        }
        if (current.packageId && dto.travelerCount > seats) await claimPackageSeats(tx, tenantId, current.packageId, dto.travelerCount - seats);
        data.travelerCount = dto.travelerCount;
      }
      datesMoved = (['departureDate', 'returnDate'] as const).some((key) => data[key] && data[key].getTime() !== current[key]?.getTime());
      return tx.booking.update({ where: { id }, data });
    });
    if (datesMoved) {
      await this.notifications.notifyMember(tenantId, booking.createdBy, 'booking:booking:update', {
        actorUserId, type: 'BOOKING_STATUS', title: 'Booking dates changed',
        body: `The travel dates of booking ${booking.bookingRef} changed.`, link: `/bookings/${id}`,
      });
      await this.notifications.notifyTripChange(booking, actorUserId, 'The travel dates changed. Open your travel plan to see them.');
    }
    return this.normalizeBigInt(booking);
  }

  /**
   * Manual lifecycle move. Payment statuses are derived from money events and
   * cancellation has its own endpoint (and capability), so neither is accepted here.
   */
  async updateStatus(tenantId: string, id: string, status: string, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    if (status === current.status) return current;
    if ((DERIVED_BOOKING_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException(
        `${status} is derived from recorded payments — record the payment on the booking's invoice instead`,
      );
    }
    if (status === 'CANCELLED') {
      throw new BadRequestException('Cancel a booking with POST /bookings/:id/cancel');
    }
    const allowed = BOOKING_STATUS_TRANSITIONS[String(current.status)] ?? [];
    if (!allowed.includes(status)) {
      throw new BadRequestException(`A ${current.status} booking cannot move to ${status}`);
    }
    // Conditional: a cancellation or a payment that landed since the read above wins, so a
    // stale move can neither revive a cancelled booking nor overwrite a derived paid status.
    const moved = await this.prisma.booking.updateMany({
      where: { id, tenantId, status: current.status },
      data: { status: status as any },
    });
    if (!moved.count) throw new ConflictException('This booking changed meanwhile. Refresh and try again.');
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id } });
    await this.announceStatus(booking, actor?.sub);
    return this.normalizeBigInt(booking);
  }

  updateBookingStatus(tenantId: string, id: string, dto: any, actor?: PayActor) {
    return this.updateStatus(tenantId, id, normalizeBookingStatus(dto.status), actor);
  }

  /** Tells the colleague who made the booking, and the travelers on it whose accounts are linked. */
  private async announceStatus(booking: { id: string; tenantId: string; bookingRef: string; status: string; createdBy: string | null }, actorUserId?: string) {
    const words = statusWords(booking.status);
    const pilgrims = await this.prisma.bookingPilgrim.findMany({ where: { bookingId: booking.id }, select: { pilgrimId: true } }).catch(() => []);
    await this.notifications.notifyMember(booking.tenantId, booking.createdBy, 'booking:booking:update', {
      actorUserId, type: 'BOOKING_STATUS', title: `Booking ${words}`,
      body: `Booking ${booking.bookingRef} is now ${words}.`, link: `/bookings/${booking.id}`,
    });
    await this.notifications.notifyLinkedTravelers(booking.tenantId, pilgrims.map((p) => p.pilgrimId), {
      actorUserId, type: 'BOOKING_STATUS', title: `Your trip booking is ${words}`,
      body: 'Open your travel plan to see the details.', link: '/travel-plan',
      email: booking.status === 'CONFIRMED' ? 'booking-confirmed' : booking.status === 'CANCELLED' ? 'booking-cancelled' : undefined,
    });
  }

  // ── Assignment actions ─────────────────────────────────────────────────
  async assignGroup(tenantId: string, id: string, groupId: string | null, actorUserId?: string) {
    return this.normalizeBigInt(await moveBookingToGroup(this.prisma, this.notifications, tenantId, id, groupId, actorUserId));
  }

  async assignPackage(tenantId: string, id: string, packageId: string, actorUserId?: string) {
    let changed = false;
    await findOwned(this.prisma.booking, id, tenantId, 'Booking', {}, { id: true });
    await findOwned(this.prisma.package, packageId, tenantId, 'Package', { deletedAt: null }, { id: true });
    const booking = await changeBooking(this.prisma, tenantId, id, async (tx, current) => {
      assertBookingOpen(current.status);
      if (current.packageId === packageId) return current;
      await claimPackageSeats(tx, tenantId, packageId, bookingSeats(current.travelerCount, current.pilgrims.length));
      changed = true;
      return tx.booking.update({ where: { id }, data: { packageId, ...NEXT_VERSION } });
    });
    if (changed) await this.notifications.notifyTripChange(booking, actorUserId, 'The package changed. Open your travel plan to see it.');
    return this.normalizeBigInt(booking);
  }

  /**
   * Kept for older clients. The paid amount is server-owned: it moves only with
   * payments recorded on the booking's invoice (finance:payment:process), never
   * by typing a number here. A status in the body follows the lifecycle rules.
   */
  async setPayment(tenantId: string, id: string, dto: { paidAmount?: number; paidAmountCents?: number; status?: string }, actor?: PayActor) {
    const booking = await this.findOne(tenantId, id);
    if (dto.paidAmount != null || dto.paidAmountCents != null) {
      throw new BadRequestException(
        "The paid amount is derived from recorded payments. Record the payment on the booking's invoice.",
      );
    }
    if (dto.status === undefined || dto.status === null) return booking;
    return this.updateStatus(tenantId, id, normalizeBookingStatus(dto.status), actor);
  }

  /**
   * Cancel a booking. Card attempts still open on it or on its invoices are
   * cancelled at the payment provider and closed first, in the section payments
   * are opened and settled under (F1): none of them can pay the cancelled booking
   * afterwards — a capture that still arrives is held for a refund. Money already
   * received stays recorded and is refunded through Finance.
   */
  async cancel(tenantId: string, id: string, reason?: string, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    if (current.status === 'CANCELLED') return current;
    if (['COMPLETED', 'REFUNDED'].includes(String(current.status))) {
      throw new BadRequestException(`A ${current.status} booking cannot be cancelled`);
    }
    const invoiceIds = (
      await this.prisma.invoice.findMany({ where: { tenantId, bookingId: id }, select: { id: true } })
    ).map((i) => i.id);
    const booking = await this.payments.closeWithOpenAttempts(
      {
        subject: 'booking',
        lockKeys: [`pay:booking:${id}`, ...invoiceIds.map((inv) => `pay:invoice:${inv}`)],
        attempts: { tenantId, OR: [{ bookingId: id }, { invoiceId: { in: invoiceIds } }] },
        reason: 'booking cancelled',
        actor,
      },
      {
        verify: async (tx) => {
          const fresh = await tx.booking.findFirst({ where: { id, tenantId }, select: { status: true } });
          if (!fresh || ['CANCELLED', 'COMPLETED', 'REFUNDED'].includes(String(fresh.status))) {
            throw new ConflictException('This booking changed meanwhile. Refresh and try again.');
          }
        },
        apply: async (tx) => {
          const cancelled = await tx.booking.update({
            where: { id },
            data: { status: 'CANCELLED' as any, cancelledAt: new Date(), cancellationReason: reason },
          });
          await releaseGroupPlace(tx, tenantId, cancelled.groupId);
          await this.releaseContractedRooms(tx, tenantId, id);
          return cancelled;
        },
      },
    );
    await this.announceStatus(booking, actor?.sub);
    return this.normalizeBigInt(booking);
  }

  /** Gives the hotel rooms placed for a booking back to their contracts. */
  private async releaseContractedRooms(tx: Prisma.TransactionClient, tenantId: string, bookingId: string) {
    const rooms = await tx.roomAssignment.findMany({ where: { tenantId, bookingId }, select: { id: true, allotmentId: true } });
    await lockRows(tx, 'allotment', rooms.map((room) => room.allotmentId));
    for (const room of rooms) {
      // Counted per deleted row: a release by hand that landed first already gave this one back.
      const released = await tx.roomAssignment.deleteMany({ where: { id: room.id } });
      if (!released.count) continue;
      await tx.allotment.updateMany({
        where: { id: room.allotmentId, tenantId, bookedRooms: { gt: 0 } },
        data: { bookedRooms: { decrement: 1 } },
      });
    }
  }

  /**
   * Generate a Finance invoice from a booking.
   * Reuses the booking's totalAmount/currency/notes and links via `bookingId`.
   * Adds a single line item describing the package.
   */
  async generateInvoice(tenantId: string, bookingId: string, actorId?: string) {
    const booking = await this.findOne(tenantId, bookingId);
    if (['CANCELLED', 'REFUNDED'].includes(String(booking.status))) {
      throw new BadRequestException(`A ${booking.status} booking cannot be invoiced`);
    }
    // Reuse the booking's live customer invoice; a voided or cancelled one is replaced. A
    // supplier invoice or credit note that mentions the booking is never it (B7).
    const live = liveCustomerInvoiceWhere(tenantId, bookingId);
    const existing = await this.prisma.invoice.findFirst({ where: live, orderBy: { createdAt: 'desc' } });
    if (existing) return this.invoiceView(existing);
    await assertNoOpenDispute(this.prisma, tenantId, bookingId);
    // Find a name for the issued-to party
    let issuedToName = 'Customer';
    const leadPilgrimId = (booking as any).pilgrims?.[0]?.pilgrimId;
    if (leadPilgrimId) {
      // Tenant-scoped: never copy another tenant's pilgrim name onto an invoice.
      const pilgrim = await this.prisma.pilgrim.findFirst({ where: { id: leadPilgrimId, tenantId } });
      if (pilgrim) {
        issuedToName = [pilgrim.firstNameEn, pilgrim.lastNameEn].filter(Boolean).join(' ').trim()
          || pilgrim.firstNameAr
          || 'Customer';
      }
    }
    const invoiceRef = await this.references.next(tenantId, 'INV', async (ref) =>
      (await this.prisma.invoice.count({ where: { tenantId, invoiceRef: ref } })) > 0,
    );
    const issuedAt = saudiToday();
    const dueAt = saudiToday();
    dueAt.setUTCDate(dueAt.getUTCDate() + 14);
    const pilgrimCount = (booking as any).pilgrims?.length ?? 1;
    const invoice = await this.prisma.$transaction(async (tx) => {
      // One creator at a time per booking, in the section its payments are settled and its
      // cancellation runs under (B6). Whoever comes second finds the first one's invoice.
      await lockBookingMoney(tx, bookingId);
      const raced = await tx.invoice.findFirst({ where: live, orderBy: { createdAt: 'desc' } });
      if (raced) return raced;
      const fresh = await tx.booking.findFirstOrThrow({
        where: { id: bookingId, tenantId },
        select: { status: true, totalAmountCents: true, paidAmountCents: true, currency: true, bookingRef: true, notes: true, ...SOLE_TRAVELER_FIELDS },
      });
      if (['CANCELLED', 'REFUNDED'].includes(String(fresh.status))) {
        throw new BadRequestException(`A ${fresh.status} booking cannot be invoiced`);
      }
      await assertNoOpenDispute(tx, tenantId, bookingId);
      const totalCents = Number(fresh.totalAmountCents ?? 0);
      // Never somebody else than the person whose name was read above.
      const sole = soleTraveler(fresh);
      const created = await tx.invoice.create({
        data: {
          tenantId,
          invoiceRef,
          bookingId,
          type: 'CUSTOMER',
          pilgrimId: sole === leadPilgrimId ? sole : null,
          issuedToName,
          issuedAt,
          dueAt,
          currency: fresh.currency.toUpperCase(),
          subtotalCents: BigInt(totalCents),
          taxCents: BigInt(0),
          discountCents: BigInt(0),
          totalCents: BigInt(totalCents),
          paidCents: BigInt(0),
          lineItems: [
            {
              description: (booking as any).package?.name ?? 'Package',
              qty: pilgrimCount,
              unitPriceCents: pilgrimCount > 0 ? Math.round(totalCents / pilgrimCount) : totalCents,
              totalCents,
            },
          ],
          status: 'DRAFT',
          notes: fresh.notes,
        },
      });
      // Money already received for the booking moves onto the invoice as payments, so the
      // invoice's paid total is backed by payment records (and a card payment can never
      // collect it a second time).
      const paid = await moveBookingMoneyOntoInvoice(tx, {
        tenantId,
        bookingId,
        bookingRef: fresh.bookingRef,
        paidAmountCents: BigInt(fresh.paidAmountCents ?? 0),
        currency: fresh.currency,
        invoiceId: created.id,
        actorId,
      });
      return tx.invoice.update({ where: { id: created.id }, data: { paidCents: paid } });
    }, { maxWait: 10_000, timeout: 20_000 });
    return this.invoiceView(invoice);
  }

  private invoiceView(invoice: any) {
    return {
      ...invoice,
      subtotalCents: Number(invoice.subtotalCents),
      taxCents: Number(invoice.taxCents),
      discountCents: Number(invoice.discountCents),
      totalCents: Number(invoice.totalCents),
      paidCents: Number(invoice.paidCents),
    };
  }

  /**
   * Attach a pilgrim to a booking (creates a BookingPilgrim).
   */
  addPilgrim(tenantId: string, bookingId: string, pilgrimId: string, actorUserId?: string) {
    return addBookingTraveler(this.prisma, this.notifications, tenantId, bookingId, pilgrimId, actorUserId);
  }

  async removePilgrim(tenantId: string, bookingId: string, pilgrimId: string, actorUserId?: string) {
    requireId(pilgrimId, 'Pilgrim');
    const status = await changeBooking(this.prisma, tenantId, bookingId, async (tx, current) => {
      assertBookingOpen(current.status);
      const removed = await tx.bookingPilgrim.deleteMany({ where: { bookingId, pilgrimId } });
      if (!removed.count) throw new NotFoundException('Pilgrim is not attached to this booking');
      // A draft is not theirs any more. An invoice already issued to them stays theirs.
      await tx.invoice.updateMany({ where: { tenantId, bookingId, pilgrimId, type: 'CUSTOMER', status: 'DRAFT' }, data: { pilgrimId: null, ...NEXT_VERSION } });
      return current.status;
    });
    if (status !== 'DRAFT') await announceListing(this.notifications, tenantId, pilgrimId, false, actorUserId);
    return { success: true };
  }

  // ── Packages ──────────────────────────────────────────────────────────────────

  /** One page when `page` or `limit` is asked for, otherwise every package: the website's pickers have no paging. */
  async findPackages(tenantId: string, query: { page?: number; limit?: number } = {}) {
    const where = { tenantId, deletedAt: null };
    const paged = query.page !== undefined || query.limit !== undefined;
    const page = query.page ?? 1;
    const take = paged ? query.limit ?? 20 : undefined;
    const [items, total] = await Promise.all([
      this.prisma.package.findMany({
        where,
        skip: take ? (page - 1) * take : undefined,
        take,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { _count: { select: { bookings: true } } },
      }),
      this.prisma.package.count({ where }),
    ]);
    const taken = await seatsTaken(this.prisma, tenantId, items.map((i) => i.id));
    return {
      items: items.map((i) => ({ ...this.normalizeBigInt(i), bookedCount: taken.get(i.id) ?? 0 })),
      total, page, limit: take ?? total, totalPages: take ? Math.ceil(total / take) : 1,
    };
  }

  async findPackage(tenantId: string, id: string) {
    const pkg = await this.prisma.package.findFirst({ where: { id, tenantId, deletedAt: null } });
    if (!pkg) throw new NotFoundException('Package not found');
    return { ...this.normalizeBigInt(pkg), bookedCount: (await seatsTaken(this.prisma, tenantId, [id])).get(id) ?? 0 };
  }

  findOnePackage = this.findPackage.bind(this);

  async createPackage(tenantId: string, dto: any) {
    assertDateOrder(dto.departureDate, dto.returnDate);
    const pkg = await this.prisma.package.create({
      data: {
        tenantId, name: dto.name, nameAr: dto.nameAr, description: dto.description,
        tripType: dto.tripType ?? dto.type ?? 'UMRAH',
        durationDays: dto.durationDays ?? 14,
        departureDate: dto.departureDate ? calendarDay(dto.departureDate) : undefined,
        returnDate: dto.returnDate ? calendarDay(dto.returnDate) : undefined,
        basePriceCents: BigInt(Math.round((dto.priceAdult ?? dto.basePriceCents ?? dto.basePrice ?? 0) * (dto.priceAdult ? 100 : 1))),
        currency: String(dto.currency ?? 'SAR').toUpperCase(),
        maxCapacity: dto.maxCapacity ?? 40,
        includes: packageIncludes(dto) ?? {},
        isPublished: false,
      },
    });
    return this.normalizeBigInt(pkg);
  }

  async updatePackage(tenantId: string, id: string, dto: any) {
    await findOwned(this.prisma.package, id, tenantId, 'Package', { deletedAt: null }, { id: true });
    // BP-03: map EVERY editable field — previously most fields (durationDays,
    // price, description, dates…) were silently dropped: 200 with no change.
    const data: any = { ...NEXT_VERSION };
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.nameAr !== undefined) data.nameAr = dto.nameAr;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.descriptionAr !== undefined) data.descriptionAr = dto.descriptionAr;
    if (dto.tier !== undefined) data.tier = dto.tier;
    if (dto.tripType !== undefined) data.tripType = dto.tripType;
    if (dto.type !== undefined) data.tripType = dto.type; // UI alias
    if (dto.durationDays !== undefined) data.durationDays = Number(dto.durationDays);
    if (dto.departureDate !== undefined) data.departureDate = dto.departureDate ? calendarDay(dto.departureDate) : null;
    if (dto.returnDate !== undefined) data.returnDate = dto.returnDate ? calendarDay(dto.returnDate) : null;
    if (dto.priceAdult !== undefined) data.basePriceCents = BigInt(Math.round(Number(dto.priceAdult) * 100));
    if (dto.basePriceCents !== undefined) data.basePriceCents = BigInt(Math.round(Number(dto.basePriceCents)));
    if (dto.currency !== undefined) data.currency = String(dto.currency).toUpperCase();
    if (dto.maxCapacity !== undefined) data.maxCapacity = Number(dto.maxCapacity);
    if (dto.isPublished !== undefined) data.isPublished = dto.isPublished;
    await this.prisma.$transaction(async (tx) => {
      await lockRows(tx, 'package', [id]);
      const current = await tx.package.findFirst({ where: { id, tenantId, deletedAt: null } });
      if (!current) throw new NotFoundException('Package not found');
      assertVersion(current, dto.rowVersion, 'package');
      const includes = packageIncludes(dto, current.includes);
      if (includes) data.includes = includes;
      assertDateOrder(data.departureDate ?? current.departureDate, data.returnDate ?? current.returnDate);
      if (data.maxCapacity !== undefined && data.maxCapacity < current.maxCapacity) {
        const taken = (await seatsTaken(tx, tenantId, [id])).get(id) ?? 0;
        if (data.maxCapacity < taken) {
          throw new ConflictException(`${taken} seats of this package are already booked, so its capacity cannot be lower than ${taken}`);
        }
      }
      await tx.package.update({ where: { id }, data });
    });
    return this.findPackage(tenantId, id);
  }

  async getStats(tenantId: string) {
    const statuses = ['DRAFT', 'CONFIRMED', 'PARTIALLY_PAID', 'FULLY_PAID', 'CANCELLED', 'COMPLETED', 'VISA_PROCESSING', 'TRAVELING'];
    const counts = await Promise.all(statuses.map(s => this.prisma.booking.count({ where: { tenantId, status: s as any } })));
    const byStatus: Record<string, number> = {};
    statuses.forEach((s, i) => { byStatus[s] = counts[i]; });
    return { total: counts.reduce((a, b) => a + b, 0), byStatus };
  }

  // alias
  getBookingStats = this.getStats.bind(this);
}
