import { assertRefundBalanceUnchanged, assertRefundProtected } from '../payments/refund-balance';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Invoice, Prisma } from '@prisma/client';
import { assertVersion, atVersion, changedMeanwhile, NEXT_VERSION } from '../../common/edit-version';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { formatMoney } from '../../common/display';
import { NotificationsService } from '../notifications/notifications.service';
import { ReferenceNumberService } from '../references/reference-number.service';
import { AuditService } from '../audit/audit.service';
import { PayActor, PaymentsService } from '../payments/payments.service';
import { assertOwnedIfPresent, requireId } from '../../common/tenant-scope';
import {
  adjustBookingPaid,
  assertBookingInvoiceable,
  assertNoOpenDispute,
  bookingCreditedByInvoice,
  liveCustomerInvoiceWhere,
  NET_SUM,
  netCents,
  inPaymentLocks,
  lockBookingMoney,
  moveBookingMoneyOntoInvoice,
  sameCurrency,
} from '../bookings/booking-money';
import { byCurrencyOrder, totalsByCurrency } from '../../common/currency';
import { saudiToday } from '../../common/dates';
import { CUSTOMER_INVOICE, invoiceTotals, isOverdueInvoice, overdueInvoice } from './invoice-totals';
import { LineItemDto } from './dto/finance.dto';
import { displayName } from '../pilgrims/account-links/link-rules';
import { isShownInvoice, SOLE_TRAVELER_FIELDS, soleTraveler } from '../travelers/invoice-access';

/** Gateways driven by the payments module — refunds/edits must go through it. */
const PROVIDER_GATEWAYS = new Set(['sandbox', 'stripe']);
const SETTLED_PAYMENT_STATUSES = new Set(['COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED']);
/** Invoice statuses reachable through the generic PUT /finance/invoices/:id. */
const INVOICE_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['ISSUED', 'SENT', 'CANCELLED', 'VOID'],
  ISSUED: ['DRAFT', 'SENT', 'OVERDUE', 'CANCELLED', 'VOID'],
  SENT: ['DRAFT', 'ISSUED', 'OVERDUE', 'CANCELLED', 'VOID'],
  OVERDUE: ['ISSUED', 'SENT', 'CANCELLED', 'VOID'],
  PARTIALLY_PAID: ['OVERDUE', 'CANCELLED', 'VOID'],
  PAID: [],
  CANCELLED: [],
  VOID: [],
};
/** Budget plan lifecycle. COMPLETED and CANCELLED are final. */
const PLAN_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['PROPOSED', 'ACCEPTED', 'CANCELLED'],
  PROPOSED: ['DRAFT', 'ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};
const PLAN_INITIAL_STATUSES = ['DRAFT', 'PROPOSED', 'ACCEPTED'];
/** A percentage (two decimals at most) of an amount, in whole cents, half a cent rounded up. */
const commissionOf = (totalCents: bigint, ratePercent: number) =>
  (totalCents * BigInt(Math.round(ratePercent * 100)) + BigInt(5_000)) / BigInt(10_000);
const LOCKED_TX = { maxWait: 10_000, timeout: 20_000 };

type Tx = Prisma.TransactionClient;

/** The status an invoice carries once its paid total changed. VOID / CANCELLED keep theirs. */
function invoiceStatusFor(current: string, paid: bigint, total: bigint): string {
  if (current === 'VOID' || current === 'CANCELLED') return current;
  if (paid <= BigInt(0))
    return current === 'PAID' || current === 'PARTIALLY_PAID' ? 'ISSUED' : current;
  return paid >= total ? 'PAID' : 'PARTIALLY_PAID';
}

const toCents = (major: unknown): bigint =>
  major == null ? BigInt(0) : BigInt(Math.round(Number(major) * 100));

@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private payments: PaymentsService,
    private references: ReferenceNumberService, // eng100-fx3
    private audit: AuditService,
  ) {}

  /**
   * Write an update that closes an invoice (VOID / CANCELLED). Card attempts still
   * open on it are cancelled at the payment provider and closed first, in the
   * section payments are opened and settled under (F1), so none of them can be
   * paid afterwards; a capture that still arrives is held for a refund.
   */
  private async closeInvoice(
    tenantId: string,
    current: { id: string; status: string },
    data: Prisma.InvoiceUpdateInput,
    actor?: PayActor,
  ) {
    return this.payments.closeWithOpenAttempts(
      {
        subject: 'invoice',
        lockKeys: [`pay:invoice:${current.id}`],
        attempts: { tenantId, invoiceId: current.id },
        reason: data.status === 'VOID' ? 'invoice voided' : 'invoice cancelled',
        actor,
      },
      {
        verify: async (tx) => {
          // Manual payments move under the row lock, not the attempts' lock: without it one
          // could settle the invoice between this check and the write that closes it.
          await this.lockInvoice(tx, current.id);
          const fresh = await tx.invoice.findFirst({
            where: { id: current.id, tenantId },
            select: { status: true },
          });
          if (fresh?.status !== current.status) {
            throw new ConflictException('This invoice changed meanwhile. Refresh and try again.');
          }
        },
        apply: (tx) => tx.invoice.update({ where: { id: current.id }, data: { ...data, ...NEXT_VERSION } }),
      },
    );
  }

  /**
   * Write an invoice that must still be as it was read: money or another person may have
   * moved it since, and an unconditional write would put its old status back over that.
   * `version` is the one an edit form was opened with, when it says.
   */
  private async updateUnchanged(
    db: Pick<Tx, 'invoice'>,
    current: { id: string; tenantId: string; status: string; paidCents: number | bigint },
    data: Prisma.InvoiceUncheckedUpdateManyInput,
    version?: number,
  ) {
    const { count } = await db.invoice.updateMany({
      where: {
        id: current.id,
        tenantId: current.tenantId,
        status: current.status as any,
        paidCents: BigInt(current.paidCents),
        ...atVersion(version),
      },
      data: { ...data, ...NEXT_VERSION },
    });
    if (!count && version != null) throw changedMeanwhile('invoice');
    if (!count) throw new ConflictException('This invoice changed meanwhile. Refresh and try again.');
    return db.invoice.findUniqueOrThrow({ where: { id: current.id } });
  }

  private static closes(status: unknown) {
    return status === 'VOID' || status === 'CANCELLED';
  }

  private normalizeInvoice(inv: any): any {
    if (!inv) return inv;
    const address = inv.issuedToAddress;
    return {
      ...inv,
      subtotalCents: Number(inv.subtotalCents ?? 0),
      taxCents: Number(inv.taxCents ?? 0),
      discountCents: Number(inv.discountCents ?? 0),
      totalCents: Number(inv.totalCents ?? 0),
      paidCents: Number(inv.paidCents ?? 0),
      isOverdue: isOverdueInvoice(inv),
      issuedToEmail:
        address && typeof address === 'object' && typeof address.email === 'string'
          ? address.email
          : null,
      ...(Array.isArray(inv.payments)
        ? { payments: inv.payments.map((p: any) => this.normalizePayment(p)) }
        : {}),
    };
  }

  /** Payment rows as the web sees them: numbers, never the provider's raw response. */
  private normalizePayment(p: any): any {
    if (!p) return p;
    const { gatewayResponse: _raw, ...rest } = p;
    return {
      ...rest,
      amountCents: Number(p.amountCents ?? 0),
      ...(p.refundedCents !== undefined ? { refundedCents: Number(p.refundedCents ?? 0) } : {}),
      ...(p.chargebackCents !== undefined ? { chargebackCents: Number(p.chargebackCents ?? 0) } : {}),
      ...(p.capturedCents != null ? { capturedCents: Number(p.capturedCents) } : {}),
      ...(p.invoice?.totalCents !== undefined
        ? { invoice: { ...p.invoice, totalCents: Number(p.invoice.totalCents) } }
        : {}),
    };
  }

  /** Row lock on an invoice for this transaction: money on one invoice moves one event at a time. */
  private async lockInvoice(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM plugin_finance.invoices WHERE id = ${id}::uuid FOR UPDATE`;
  }

  private async lockPayment(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM plugin_finance.payments WHERE id = ${id}::uuid FOR UPDATE`;
  }

  async findInvoices(tenantId: string, query: any) {
    const { status, type, search, bookingId, page = 1, limit = 20 } = query;
    const skip = (+page - 1) * +limit;
    const where: Prisma.InvoiceWhereInput = { tenantId };
    // "Overdue" finds what is late by its due day too, not only what someone marked.
    if (status === 'OVERDUE') where.AND = overdueInvoice();
    else if (status) where.status = status;
    if (type) where.type = type;
    if (bookingId) where.bookingId = bookingId;
    if (search) {
      where.OR = [
        { invoiceRef: { contains: String(search), mode: 'insensitive' } },
        { issuedToName: { contains: String(search), mode: 'insensitive' } },
      ];
    }
    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        skip,
        take: +limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          payments: {
            select: { id: true, amountCents: true, status: true, gateway: true, paidAt: true },
          },
        },
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return {
      items: items.map((i) => this.normalizeInvoice(i)),
      total,
      page: +page,
      limit: +limit,
      totalPages: Math.ceil(total / +limit),
    };
  }

  async findOne(tenantId: string, id: string) {
    const inv = await this.prisma.invoice.findFirst({
      where: { id, tenantId },
      include: { payments: { orderBy: { createdAt: 'asc' } } },
    });
    if (!inv) throw new NotFoundException('Invoice not found');
    // Who the invoice is from. Finance staff need it on the printed invoice and may not hold
    // the permission to read the organization's profile.
    const issuer = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, nameAr: true, licenseNumber: true, email: true, phone: true, website: true, country: true },
    });
    return { ...this.normalizeInvoice(inv), issuer };
  }

  /** The booking's travelers, and the one its invoice is for when it can only be one (invoice-access.ts). */
  private async bookingTravelers(db: Pick<Tx, 'booking'>, tenantId: string, bookingId: string) {
    const booking = await db.booking.findFirst({ where: { id: bookingId, tenantId }, select: SOLE_TRAVELER_FIELDS });
    return { listed: booking?.pilgrims.map((p) => p.pilgrimId) ?? [], sole: booking ? soleTraveler(booking) : null };
  }

  /** Whom an invoice names after it moves to another booking, when the edit does not say. */
  private async namedAfterMove(tenantId: string, current: { status: string; bookingId: string | null; pilgrimId: string | null }, bookingId: string) {
    const { listed, sole } = await this.bookingTravelers(this.prisma, tenantId, bookingId);
    if (current.pilgrimId) return listed.includes(current.pilgrimId) ? current.pilgrimId : null;
    return current.status === 'DRAFT' && !current.bookingId ? sole : null;
  }

  /**
   * Tell the traveler an invoice belongs to, once it is issued, or once an issued one is given
   * to them. Each traveler hears of an invoice once, also when it goes back to a draft and is
   * issued again. A lost notice must not fail the change, which is already saved.
   */
  private async tellInvoiceTraveler(tenantId: string, before: any, after: any, actorUserId?: string) {
    const travelerId: string | null = after.pilgrimId;
    if (!travelerId || !isShownInvoice(after) || (isShownInvoice(before) && before.pilgrimId === travelerId)) return;
    try {
      if (!(await this.prisma.pilgrim.count({ where: { id: travelerId, tenantId, deletedAt: null } }))) return;
      const issuer = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
      await this.notifications.notifyLinkedTravelers(tenantId, [travelerId], {
        actorUserId, type: 'BOOKING_STATUS', title: 'You have a new invoice',
        body: `${issuer?.name ?? 'Your organization'} issued invoice ${after.invoiceRef} to you.`,
        link: `/travel-plan/invoices/${after.id}`, email: 'invoice-issued', once: `invoice:${after.id}`,
      });
    } catch (error) {
      this.logger.warn(`invoice notice failed: ${(error as Error).message}`);
    }
  }

  /** Which traveler sees this invoice in their own account (the rule is in invoice-access.ts), and the booking's travelers to choose from. */
  async invoiceTraveler(tenantId: string, id: string) {
    const inv = await this.prisma.invoice.findFirst({
      where: { id, tenantId },
      select: { type: true, status: true, bookingId: true, pilgrimId: true },
    });
    if (!inv) throw new NotFoundException('Invoice not found');
    const listed = inv.bookingId ? (await this.bookingTravelers(this.prisma, tenantId, inv.bookingId)).listed : [];
    const people = await this.prisma.pilgrim.findMany({
      where: { tenantId, deletedAt: null, id: { in: inv.pilgrimId ? [...listed, inv.pilgrimId] : listed } },
      select: { id: true, firstNameEn: true, lastNameEn: true },
    });
    const choices = people
      .sort((a, b) => listed.indexOf(a.id) - listed.indexOf(b.id))
      .map((p) => ({ id: p.id, name: displayName(p.firstNameEn, p.lastNameEn) }));
    const traveler = choices.find((c) => c.id === inv.pilgrimId) ?? null;
    const linked = !!traveler && (await this.prisma.pilgrimAccountLink.count({ where: { tenantId, pilgrimId: traveler.id, status: 'ACTIVE' } })) > 0;
    return {
      traveler,
      linked,
      visible: linked && isShownInvoice(inv),
      choices: inv.type === 'CUSTOMER' ? choices : [],
    };
  }

  /**
   * Every party id on an invoice must resolve for the caller: bookings and
   * pilgrims inside the tenant; vendors either owned by the tenant or a
   * VERIFIED marketplace vendor (a read-only business link — never mutated).
   */
  private async assertInvoiceParties(tenantId: string, dto: any) {
    await assertOwnedIfPresent(this.prisma.booking, dto.bookingId, tenantId, 'Booking');
    await assertOwnedIfPresent(this.prisma.pilgrim, dto.pilgrimId, tenantId, 'Pilgrim', {
      deletedAt: null,
    });
    if (dto.vendorId !== undefined && dto.vendorId !== null && dto.vendorId !== '') {
      const vendorId = requireId(dto.vendorId, 'Vendor');
      const vendor = await this.prisma.vendor.findFirst({
        where: { id: vendorId, OR: [{ tenantId }, { status: 'VERIFIED' as any }] },
        select: { id: true },
      });
      if (!vendor) throw new NotFoundException('Vendor not found');
    }
  }

  /** The billing address object, with the customer's email kept alongside it. */
  private issuedToAddress(dto: any, current?: unknown): Prisma.InputJsonValue | undefined {
    const base =
      dto.issuedToAddress !== undefined
        ? dto.issuedToAddress
        : current && typeof current === 'object'
          ? current
          : typeof current === 'string'
            ? { line1: current }
            : undefined;
    if (dto.counterpartyEmail === undefined) return base as Prisma.InputJsonValue | undefined;
    return { ...(base ?? {}), email: dto.counterpartyEmail } as Prisma.InputJsonValue;
  }

  /** What the lines add up to, before tax: quantity times unit price, or the line's own total. */
  private static linesCents(lines?: LineItemDto[] | null): bigint {
    return (lines ?? []).reduce((sum, line) => {
      const unit = line.unitPriceCents ?? (line.unitPrice == null ? null : line.unitPrice * 100);
      const cents =
        unit == null
          ? (line.totalCents ?? (line.total ?? 0) * 100)
          : unit * (line.qty ?? line.quantity ?? 1);
      return sum + BigInt(Math.round(cents));
    }, BigInt(0));
  }

  async createInvoice(tenantId: string, dto: any, createdBy?: string) {
    await this.assertInvoiceParties(tenantId, dto);
    if (dto.bookingId && (dto.type ?? 'CUSTOMER') === 'CUSTOMER') {
      await assertBookingInvoiceable(this.prisma, tenantId, dto.bookingId);
      const live = await this.prisma.invoice.findFirst({
        where: liveCustomerInvoiceWhere(tenantId, dto.bookingId),
        select: { id: true },
      });
      if (live) throw FinanceService.liveInvoiceConflict(live.id);
    }
    // A12-3: per-organization sequence instead of five random digits.
    const invoiceRef = await this.references.next(tenantId, 'INV', async (ref) =>
      (await this.prisma.invoice.count({ where: { tenantId, invoiceRef: ref } })) > 0,
    );
    // The mobile form sends only its lines, so the subtotal is their sum when none is given.
    const subtotalCents =
      dto.subtotal == null && dto.subtotalCents == null
        ? FinanceService.linesCents(dto.lineItems)
        : BigInt(Math.round((dto.subtotal ?? dto.subtotalCents ?? 0) * (dto.subtotal ? 100 : 1)));
    const taxCents = BigInt(Math.round((dto.tax ?? dto.taxCents ?? 0) * (dto.tax ? 100 : 1)));
    const discountCents = BigInt(Math.round(Number(dto.discountCents ?? 0)));
    if (subtotalCents < BigInt(0) || taxCents < BigInt(0) || discountCents < BigInt(0)) {
      throw new BadRequestException('Amounts must not be negative');
    }
    if (discountCents > subtotalCents + taxCents) {
      throw new BadRequestException('Discount must not exceed the invoice subtotal plus tax');
    }
    // Server-computed total; client-sent total/totalCents are ignored.
    const totalCents = subtotalCents + taxCents - discountCents;
    const dueAt = dto.dueAt ?? dto.dueDate;
    const issuedAt = dto.issuedAt ?? dto.issueDate;
    const type = dto.type ?? 'CUSTOMER';
    const currency = String(dto.currency ?? 'SAR').toUpperCase();
    const data: Prisma.InvoiceUncheckedCreateInput = {
      tenantId,
      invoiceRef,
      type,
      bookingId: dto.bookingId,
      pilgrimId: dto.pilgrimId,
      vendorId: dto.vendorId,
      issuedToName: dto.issuedToName ?? dto.counterpartyName ?? dto.clientName ?? 'Unknown',
      issuedToAddress: this.issuedToAddress(dto),
      subtotalCents,
      taxCents,
      discountCents,
      totalCents,
      currency,
      // status is server-owned: a new invoice always starts as DRAFT (schema default)
      issuedAt: issuedAt ? new Date(issuedAt) : saudiToday(),
      dueAt: dueAt ? new Date(dueAt) : undefined,
      lineItems: dto.lineItems ?? [],
      notes: dto.notes,
      createdBy,
    };
    if (!dto.bookingId || type !== 'CUSTOMER') {
      return this.normalizeInvoice(await this.prisma.invoice.create({ data }));
    }
    const bookingId: string = dto.bookingId;
    // A booking's customer invoice carries the money already received for the booking, the
    // same as one made by POST /bookings/:id/generate-invoice, and there is only one live (B11).
    return this.normalizeInvoice(
      await this.prisma.$transaction(async (tx) => {
        await lockBookingMoney(tx, bookingId);
        await assertBookingInvoiceable(tx, tenantId, bookingId);
        const live = await tx.invoice.findFirst({
          where: liveCustomerInvoiceWhere(tenantId, bookingId),
          select: { id: true },
        });
        if (live) throw FinanceService.liveInvoiceConflict(live.id);
        const pilgrimId = dto.pilgrimId === undefined ? (await this.bookingTravelers(tx, tenantId, bookingId)).sole : dto.pilgrimId;
        const created = await tx.invoice.create({ data: { ...data, pilgrimId } });
        return this.takeBookingMoney(tx, created, bookingId, createdBy);
      }, LOCKED_TX),
    );
  }

  /**
   * Put the money already received for a booking onto its customer invoice, under the booking's
   * lock. An invoice in another currency than the booking takes none of it.
   */
  private async takeBookingMoney(tx: Tx, inv: Invoice, bookingId: string, actorId?: string): Promise<Invoice> {
    const { tenantId, currency } = inv;
    const booking = await tx.booking.findFirst({
      where: { id: bookingId, tenantId },
      select: { bookingRef: true, paidAmountCents: true, currency: true },
    });
    if (!booking || !sameCurrency(booking.currency, currency)) return inv;
    await assertNoOpenDispute(tx, tenantId, bookingId);
    const paid = await moveBookingMoneyOntoInvoice(tx, {
      tenantId,
      bookingId,
      bookingRef: booking.bookingRef,
      paidAmountCents: BigInt(booking.paidAmountCents ?? 0),
      currency,
      invoiceId: inv.id,
      actorId,
    });
    if (paid === BigInt(0)) return inv;
    // A draft keeps its status until it is issued; an issued invoice shows what it now carries.
    const status = inv.status === 'DRAFT' ? inv.status : invoiceStatusFor(inv.status, paid, BigInt(inv.totalCents));
    return tx.invoice.update({
      where: { id: inv.id },
      data: { paidCents: paid, status: status as any, ...(status === 'PAID' ? { paidAt: new Date() } : {}) },
    });
  }

  /**
   * Write an edit that changes which booking an invoice bills, or how (its type or currency).
   * The same rules as making the invoice for that booking apply (B6, B11): one live customer
   * invoice per booking, and it takes the money the booking already received. An invoice with
   * payments cannot be re-pointed, because they were counted towards the booking it had.
   */
  private async relinkInvoice(
    tenantId: string,
    current: { id: string; tenantId: string; status: string; paidCents: number | bigint; bookingId: string | null },
    data: Prisma.InvoiceUncheckedUpdateManyInput,
    next: { bookingId: string | null; type: string },
    actor?: PayActor,
    version?: number,
  ) {
    const bills = next.type === 'CUSTOMER' && !FinanceService.closes(current.status) ? next.bookingId : null;
    return this.prisma.$transaction(async (tx) => {
      const bookings = [current.bookingId, next.bookingId].filter((b): b is string => !!b);
      for (const b of [...new Set(bookings)].sort()) await lockBookingMoney(tx, b);
      // The lock card attempts on the invoice are opened and settled under.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pay:invoice:${current.id}`}, 0))`;
      await this.lockInvoice(tx, current.id);
      const payments = await tx.payment.count({
        where: { tenantId, invoiceId: current.id, status: { not: 'FAILED' as any } },
      });
      if (payments) {
        throw new BadRequestException(
          'The booking, type and currency of an invoice with payments cannot change. Void it and issue a new one.',
        );
      }
      if (bills) {
        if (bills !== current.bookingId) await assertBookingInvoiceable(tx, tenantId, bills);
        const live = await tx.invoice.findFirst({
          where: { AND: [liveCustomerInvoiceWhere(tenantId, bills), { id: { not: current.id } }] },
          select: { id: true },
        });
        if (live) throw FinanceService.liveInvoiceConflict(live.id);
      }
      const updated = await this.updateUnchanged(tx, current, data, version);
      return bills ? this.takeBookingMoney(tx, updated, bills, actor?.sub) : updated;
    }, LOCKED_TX);
  }

  private static liveInvoiceConflict(invoiceId: string) {
    return new ConflictException({
      code: 'BOOKING_HAS_LIVE_INVOICE',
      message: 'This booking already has a customer invoice. Use it, or void it before making another.',
      details: { invoiceId },
    });
  }

  /** DRAFT → ISSUED. An invoice that already carries money is issued as (partially) paid. */
  async issueInvoice(tenantId: string, id: string, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    if (current.status === 'ISSUED') return current;
    // A voided, cancelled or paid invoice cannot be re-issued.
    this.assertInvoiceTransition(current, 'ISSUED');
    const status = invoiceStatusFor(
      'ISSUED',
      BigInt(current.paidCents),
      BigInt(current.totalCents),
    );
    const issued = await this.updateUnchanged(this.prisma, current, {
      status: status as any,
      issuedAt: saudiToday(),
      ...(status === 'PAID' ? { paidAt: new Date() } : {}),
    });
    await this.tellInvoiceTraveler(tenantId, current, issued, actor?.sub);
    return this.normalizeInvoice(issued);
  }

  async voidInvoice(tenantId: string, id: string, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    if (current.status === 'VOID') return current;
    this.assertInvoiceTransition(current, 'VOID');
    return this.normalizeInvoice(
      await this.closeInvoice(tenantId, current, { status: 'VOID' }, actor),
    );
  }

  /**
   * Record a manual payment (cash, bank transfer, card terminal…). Only issued
   * invoices take money; the amount is capped at the outstanding balance, read
   * under a row lock so two recordings cannot both fit the same balance. A
   * replayed idempotency key returns the first recording. `expectedPaidCents` refuses
   * the same payment entered from two open pages, which each have a key of their own.
   */
  async recordPayment(tenantId: string, invoiceId: string, dto: any, actorUserId?: string) {
    await this.findOne(tenantId, invoiceId);
    // Gateway payments are created only by the payments module (they are refundable through the provider).
    const gateway = String(dto.gateway ?? dto.method ?? 'cash');
    if (PROVIDER_GATEWAYS.has(gateway.toLowerCase())) {
      throw new BadRequestException('A manual payment cannot be recorded as a provider payment');
    }
    const amountCents = BigInt(
      Math.round((dto.amount ?? dto.amountCents ?? 0) * (dto.amount ? 100 : 1)),
    );
    if (amountCents <= BigInt(0))
      throw new BadRequestException('Payment amount must be greater than zero.');
    const paidAt = dto.paidAt ? new Date(dto.paidAt) : new Date();
    if (paidAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
      throw new BadRequestException('The payment date cannot be in the future');
    }
    const clientKey = typeof dto.idempotencyKey === 'string' ? dto.idempotencyKey.trim() : '';

    const outcome = await this.prisma.$transaction(async (tx) => {
      // The booking first, as every money event on it does (R2), then the invoice.
      const owner = await tx.invoice.findFirst({ where: { id: invoiceId, tenantId }, select: { bookingId: true } });
      if (owner?.bookingId) await lockBookingMoney(tx, owner.bookingId);
      await this.lockInvoice(tx, invoiceId);
      if (clientKey) {
        const existing = await tx.payment.findUnique({ where: { idempotencyKey: clientKey } });
        if (existing) {
          if (existing.tenantId !== tenantId || existing.invoiceId !== invoiceId) {
            throw new ConflictException('Idempotency key already used');
          }
          return { payment: existing, replay: true };
        }
      }
      const inv = await tx.invoice.findFirstOrThrow({ where: { id: invoiceId, tenantId } });
      if (inv.bookingId !== (owner?.bookingId ?? null)) {
        throw new ConflictException('This invoice changed meanwhile. Refresh and try again.');
      }
      if (dto.expectedPaidCents !== undefined && BigInt(dto.expectedPaidCents) !== BigInt(inv.paidCents ?? 0)) {
        throw new ConflictException({
          code: 'INVOICE_PAID_AMOUNT_CHANGED',
          message: 'The paid amount of this invoice changed after you opened it, so this payment was not recorded. Check the payments on the invoice before you record it.',
        });
      }
      const creditedBookingId = await bookingCreditedByInvoice(tx, inv);
      if (inv.status === 'DRAFT') {
        throw new BadRequestException('Issue the invoice before recording a payment');
      }
      if (['VOID', 'CANCELLED'].includes(String(inv.status))) {
        throw new BadRequestException(`Invoice is ${inv.status} and cannot take payments`);
      }
      const currency = String(inv.currency ?? 'SAR');
      if (dto.currency && String(dto.currency).toUpperCase() !== currency.toUpperCase()) {
        throw new BadRequestException(`Currency must be ${currency}`);
      }
      // Server-authoritative: amount > 0 and ≤ outstanding.
      const total = BigInt(inv.totalCents);
      const outstanding = total - BigInt(inv.paidCents ?? 0);
      if (amountCents > outstanding) {
        const fmt = (c: bigint) => `${currency} ${(Number(c) / 100).toLocaleString()}`;
        throw new BadRequestException(
          outstanding <= BigInt(0)
            ? 'This invoice is already fully paid.'
            : `Amount exceeds the outstanding balance (${fmt(outstanding)}).`,
        );
      }

      const payment = await tx.payment.create({
        data: {
          tenantId,
          invoiceId,
          bookingId: creditedBookingId,
          pilgrimId: inv.pilgrimId,
          amountCents,
          currency,
          gateway,
          gatewayRef: dto.gatewayRef ?? dto.referenceNumber,
          status: 'COMPLETED',
          paidAt,
          idempotencyKey: clientKey || `pay-${invoiceId}-${randomUUID()}`,
        },
      });
      // Status is derived from the cumulative paid total, so two partial
      // payments that sum to the total reach PAID.
      const newPaid = BigInt(inv.paidCents ?? 0) + amountCents;
      const status = invoiceStatusFor(inv.status, newPaid, total);
      await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          paidCents: newPaid,
          status: status as any,
          paidAt: status === 'PAID' ? new Date() : null,
        },
      });
      if (creditedBookingId) await adjustBookingPaid(tx, creditedBookingId, amountCents);
      return { payment, replay: false, inv };
    }, LOCKED_TX);

    if (!outcome.replay && outcome.inv) {
      await this.notifications.notifyMember(tenantId, outcome.inv.createdBy, 'finance:payment:read', {
        actorUserId,
        type: 'PAYMENT_RECEIVED',
        title: 'Payment received',
        body: `${formatMoney(outcome.payment.currency, amountCents)} received for invoice ${outcome.inv.invoiceRef}.`,
        link: `/finance/invoices/${invoiceId}`,
      });
    }
    return { ...this.normalizePayment(outcome.payment), idempotentReplay: outcome.replay };
  }

  async findPayments(tenantId: string, query: any) {
    const { page = 1, limit = 20, status } = query;
    const skip = (+page - 1) * +limit;
    const where: Prisma.PaymentWhereInput = { tenantId, ...(status ? { status } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        skip,
        take: +limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { invoice: { select: { invoiceRef: true, issuedToName: true, type: true } } },
      }),
      this.prisma.payment.count({ where }),
    ]);
    return {
      items: items.map((p) => this.normalizePayment(p)),
      total,
      page: +page,
      limit: +limit,
      totalPages: Math.ceil(total / +limit),
    };
  }

  /**
   * Organization totals in its main currency (SAR when it bills in SAR).
   * Figures in other currencies are reported separately, never added to it.
   */
  async getSummary(tenantId: string) {
    const [main, ...others] = await invoiceTotals(this.prisma, { tenantId });
    return {
      currency: main.currency,
      /** What was collected, and how many invoices are paid in full. */
      paid: { amountCents: main.collectedCents, count: main.paidCount },
      outstanding: { amountCents: main.outstandingCents, count: main.outstandingCount },
      draft: { amountCents: main.draftCents, count: main.draftCount },
      otherCurrencies: others,
    };
  }

  // ── Invoice edit / status / delete ─────────────────────────────────────
  async updateInvoice(tenantId: string, id: string, dto: any, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    assertVersion(current, dto.rowVersion, 'invoice');
    await this.assertInvoiceParties(tenantId, {
      bookingId: dto.bookingId,
      pilgrimId: dto.pilgrimId,
      vendorId: dto.vendorId,
    });
    const data: any = {};
    if (
      dto.clientName !== undefined &&
      dto.issuedToName === undefined &&
      dto.counterpartyName === undefined
    ) {
      data.issuedToName = dto.clientName;
    }
    if (dto.issuedToName !== undefined) data.issuedToName = dto.issuedToName;
    if (dto.counterpartyName !== undefined) data.issuedToName = dto.counterpartyName;
    if (dto.type !== undefined) data.type = dto.type;
    if (dto.notes !== undefined) data.notes = dto.notes;
    if (dto.bookingId !== undefined) data.bookingId = dto.bookingId || null;
    if (dto.pilgrimId !== undefined) data.pilgrimId = dto.pilgrimId || null;
    if (dto.vendorId !== undefined) data.vendorId = dto.vendorId || null;
    if (dto.issuedToAddress !== undefined || dto.counterpartyEmail !== undefined) {
      data.issuedToAddress = this.issuedToAddress(dto, current.issuedToAddress);
    }
    const dueAt = dto.dueAt !== undefined ? dto.dueAt : dto.dueDate;
    if (dueAt !== undefined) data.dueAt = dueAt ? new Date(dueAt) : null;
    if (dto.status !== undefined && dto.status !== null && dto.status !== current.status) {
      // Closing an invoice is an approval decision: PUT /finance/invoices/:id/status and
      // POST …/void both require finance:invoice:approve, while this route only requires
      // finance:invoice:create. Accepting VOID/CANCELLED here let a custom role with create
      // but not approve close an invoice (found by FX1).
      if (FinanceService.closes(String(dto.status))) {
        throw new ForbiddenException({
          code: 'INVOICE_CLOSE_REQUIRES_APPROVAL',
          message: 'Voiding or cancelling an invoice needs the invoice approval capability. Use the void action.',
        });
      }
      this.assertInvoiceTransition(current, String(dto.status));
      data.status = dto.status;
      if (dto.status === 'ISSUED' && !current.issuedAt) data.issuedAt = saudiToday();
    }

    // What was billed is fixed once the invoice is issued: correct a mistake by
    // voiding it and issuing a new one, so a customer never sees a moving total.
    const touchesBilling =
      [
        dto.subtotal,
        dto.subtotalCents,
        dto.tax,
        dto.taxCents,
        dto.discountCents,
        dto.lineItems,
      ].some((v) => v !== undefined) ||
      (dto.currency !== undefined && String(dto.currency).toUpperCase() !== current.currency.toUpperCase());
    if (touchesBilling && current.status !== 'DRAFT') {
      throw new BadRequestException(
        `Amounts, line items and currency of a ${current.status} invoice cannot change. Void it and issue a new one.`,
      );
    }
    if (dto.currency !== undefined) data.currency = String(dto.currency).toUpperCase();
    if (dto.lineItems !== undefined) data.lineItems = dto.lineItems;
    if (dto.subtotal !== undefined) data.subtotalCents = toCents(dto.subtotal);
    if (dto.subtotalCents !== undefined)
      data.subtotalCents = BigInt(Math.round(Number(dto.subtotalCents)));
    if (dto.tax !== undefined) data.taxCents = toCents(dto.tax);
    if (dto.taxCents !== undefined) data.taxCents = BigInt(Math.round(Number(dto.taxCents)));
    if (dto.discountCents !== undefined)
      data.discountCents = BigInt(Math.round(Number(dto.discountCents)));
    if (
      data.subtotalCents !== undefined ||
      data.taxCents !== undefined ||
      data.discountCents !== undefined
    ) {
      const sub = BigInt(data.subtotalCents ?? current.subtotalCents);
      const tax = BigInt(data.taxCents ?? current.taxCents);
      const discount = BigInt(data.discountCents ?? current.discountCents ?? 0);
      if (sub < BigInt(0) || tax < BigInt(0) || discount < BigInt(0)) {
        throw new BadRequestException('Amounts must not be negative');
      }
      if (discount > sub + tax)
        throw new BadRequestException('Discount must not exceed the invoice subtotal plus tax');
      const total = sub + tax - discount;
      if (total < BigInt(current.paidCents ?? 0)) {
        throw new BadRequestException('Invoice total cannot be lower than the amount already paid');
      }
      data.totalCents = total;
    }
    if (FinanceService.closes(data.status)) {
      return this.normalizeInvoice(await this.closeInvoice(tenantId, current, data, actor));
    }
    const next = {
      bookingId: data.bookingId !== undefined ? data.bookingId : current.bookingId,
      type: data.type ?? current.type,
    };
    if (next.bookingId && next.bookingId !== current.bookingId && data.pilgrimId === undefined) {
      data.pilgrimId = await this.namedAfterMove(tenantId, current, next.bookingId);
    }
    const relinked =
      next.bookingId !== current.bookingId ||
      (!!next.bookingId &&
        (next.type !== current.type || (data.currency ?? current.currency) !== current.currency));
    const updated = relinked
      ? await this.relinkInvoice(tenantId, current, data, next, actor, dto.rowVersion)
      : await this.updateUnchanged(this.prisma, current, data, dto.rowVersion);
    await this.tellInvoiceTraveler(tenantId, current, updated, actor?.sub);
    return this.normalizeInvoice(updated);
  }

  /**
   * Generic-update status changes: only valid lifecycle moves. PAID and
   * PARTIALLY_PAID are derived from recorded payments, never set by hand here.
   */
  private assertInvoiceTransition(current: any, next: string) {
    if (next === 'PAID' || next === 'PARTIALLY_PAID') {
      throw new BadRequestException(
        'Invoice payment status is derived from recorded payments — record a payment instead',
      );
    }
    const allowed = INVOICE_TRANSITIONS[current.status] ?? [];
    if (!allowed.includes(next)) {
      throw new BadRequestException(`Invoice cannot move from ${current.status} to ${next}`);
    }
    if (next === 'DRAFT' && BigInt(current.paidCents ?? 0) > BigInt(0)) {
      throw new BadRequestException('An invoice with recorded payments cannot return to DRAFT');
    }
  }

  /** Apply a paid-amount delta to an invoice (inside the caller's transaction) and re-derive its status. */
  private async adjustInvoicePaid(tx: Tx, invoiceId: string, tenantId: string, deltaCents: bigint) {
    const inv = await tx.invoice.findFirst({ where: { id: invoiceId, tenantId } });
    if (!inv) return;
    let newPaid = BigInt(inv.paidCents) + deltaCents;
    if (newPaid < BigInt(0)) newPaid = BigInt(0);
    const status = invoiceStatusFor(inv.status, newPaid, BigInt(inv.totalCents));
    await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        paidCents: newPaid,
        status: status as any,
        paidAt: status === 'PAID' ? (inv.paidAt ?? new Date()) : null,
      },
    });
  }

  async setInvoiceStatus(tenantId: string, id: string, status: string, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    if (status === current.status) return current;
    // Same lifecycle rules as PUT /finance/invoices/:id — PAID / PARTIALLY_PAID are derived from payments.
    this.assertInvoiceTransition(current, status);
    const patch: any = { status };
    if (status === 'ISSUED' && !current.issuedAt) patch.issuedAt = saudiToday();
    if (FinanceService.closes(status)) {
      return this.normalizeInvoice(await this.closeInvoice(tenantId, current, patch, actor));
    }
    const updated = await this.updateUnchanged(this.prisma, current, patch);
    await this.tellInvoiceTraveler(tenantId, current, updated, actor?.sub);
    return this.normalizeInvoice(updated);
  }

  /**
   * DELETE cancels a draft that was never issued. An issued invoice is a
   * document the customer may hold, so it is voided (finance:invoice:approve)
   * rather than quietly cancelled.
   */
  async deleteInvoice(tenantId: string, id: string, actor?: PayActor) {
    const current = await this.findOne(tenantId, id);
    if (current.status === 'CANCELLED') return current;
    if (current.status !== 'DRAFT') {
      throw new BadRequestException(
        `Only a draft invoice can be cancelled here. This one is ${current.status}; void it instead.`,
      );
    }
    return this.normalizeInvoice(
      await this.closeInvoice(tenantId, current, { status: 'CANCELLED' as any }, actor),
    );
  }

  // ── Payment management ─────────────────────────────────────────────────
  async findOnePayment(tenantId: string, id: string) {
    const p = await this.prisma.payment.findFirst({
      where: { id, tenantId },
      include: { invoice: { select: { invoiceRef: true, issuedToName: true, totalCents: true } } },
    });
    if (!p) throw new NotFoundException('Payment not found');
    return this.normalizePayment(p);
  }

  /**
   * Manual payment bookkeeping. Provider-driven payments (sandbox/stripe) are
   * read-only here; amounts change only while a manual payment is unsettled;
   * status moves keep the linked invoice's and booking's paid totals consistent.
   */
  async updatePayment(tenantId: string, id: string, dto: any) {
    const p0 = await this.findOnePayment(tenantId, id);
    const isProvider = PROVIDER_GATEWAYS.has(String(p0.gateway).toLowerCase());
    const touchesMoney =
      dto.status !== undefined ||
      dto.amount !== undefined ||
      dto.amountCents !== undefined ||
      dto.gateway !== undefined ||
      dto.method !== undefined;
    if (isProvider && touchesMoney) {
      throw new BadRequestException(
        'Gateway payments are managed by the payment provider — use /payments endpoints',
      );
    }
    const newGateway = dto.method ?? dto.gateway;
    if (newGateway !== undefined && PROVIDER_GATEWAYS.has(String(newGateway).toLowerCase())) {
      throw new BadRequestException('A manual payment cannot be re-labelled as a provider payment');
    }

    // Booking, invoice, payment, in that order; restarts if the payment moved meanwhile (R3).
    const updated = await inPaymentLocks((fn) => this.prisma.$transaction(fn, LOCKED_TX), id, async (tx, p) => {
      const data: any = {};
      if (dto.gateway !== undefined) data.gateway = dto.gateway;
      if (dto.method !== undefined) data.gateway = dto.method;
      if (dto.gatewayRef !== undefined) data.gatewayRef = dto.gatewayRef;
      if (dto.referenceNumber !== undefined) data.gatewayRef = dto.referenceNumber;
      if (dto.paidAt !== undefined) data.paidAt = dto.paidAt ? new Date(dto.paidAt) : null;

      let amount = BigInt(p.amountCents);
      if (dto.amount !== undefined || dto.amountCents !== undefined) {
        if (SETTLED_PAYMENT_STATUSES.has(p.status)) {
          throw new BadRequestException(`The amount of a ${p.status} payment cannot be changed`);
        }
        amount =
          dto.amountCents !== undefined
            ? BigInt(Math.round(Number(dto.amountCents)))
            : toCents(dto.amount);
        if (amount <= BigInt(0))
          throw new BadRequestException('Payment amount must be greater than zero');
        data.amountCents = amount;
      }

      const prevStatus = p.status as string;
      const nextStatus =
        dto.status !== undefined && dto.status !== null ? String(dto.status) : prevStatus;
      let delta = BigInt(0);
      if (nextStatus !== prevStatus) {
        if (nextStatus === 'REFUNDED' || nextStatus === 'PARTIALLY_REFUNDED') {
          throw new BadRequestException(
            'Use POST /finance/payments/:id/refund to refund a payment',
          );
        }
        if (prevStatus === 'REFUNDED' || prevStatus === 'PARTIALLY_REFUNDED') {
          throw new BadRequestException(`A ${prevStatus} payment cannot change status`);
        }
        if (nextStatus === 'DISPUTED' || prevStatus === 'DISPUTED') {
          throw new BadRequestException('Disputes are recorded by the payment provider');
        }
        if (nextStatus === 'COMPLETED') {
          // Settling a payment: it must fit the invoice's outstanding balance.
          if (p.invoiceId) {
            const inv = await tx.invoice.findFirst({ where: { id: p.invoiceId, tenantId } });
            if (inv) {
              if (inv.status === 'DRAFT' || inv.status === 'VOID' || inv.status === 'CANCELLED') {
                throw new BadRequestException(`Invoice is ${inv.status} and cannot take payments`);
              }
              const outstanding = BigInt(inv.totalCents) - BigInt(inv.paidCents);
              if (amount > outstanding) {
                throw new BadRequestException(
                  'Payment amount exceeds the invoice outstanding balance',
                );
              }
            }
          }
          delta = amount;
          if (data.paidAt === undefined && !p.paidAt) data.paidAt = new Date();
        } else if (prevStatus === 'COMPLETED') {
          // Un-settling a manual payment removes it from the paid totals.
          delta = -(amount - BigInt(p.refundedCents ?? 0));
        }
        data.status = nextStatus;
        if (nextStatus === 'FAILED') data.failedAt = new Date();
      }

      const row = await tx.payment.update({ where: { id }, data });
      if (delta !== BigInt(0)) {
        if (p.invoiceId) await this.adjustInvoicePaid(tx, p.invoiceId, tenantId, delta);
        if (p.bookingId) await adjustBookingPaid(tx, p.bookingId, delta);
      }
      return row;
    });
    return this.normalizePayment(updated);
  }

  /**
   * Refund a manual (non-provider) payment. Capped at the refundable balance
   * (amount − already refunded); partial refunds accumulate. The payment row is
   * locked so two refunds cannot both fit the same balance.
   *
   * The caller must send an Idempotency-Key or the refunded total it saw (B8). The reason
   * is written to the payment ledger with the refund and to the audit log (B9). Once the
   * refund has committed nothing that follows may fail the request: a failure would release
   * the idempotency key and let a retry refund a second time (B9).
   */
  async refundPayment(
    tenantId: string,
    id: string,
    amount?: number,
    expectedRefundedCents?: number,
    opts: { reason?: string; actor?: PayActor; idempotencyKey?: string } = {},
  ) {
    const p0 = await this.findOnePayment(tenantId, id);
    if (PROVIDER_GATEWAYS.has(String(p0.gateway).toLowerCase())) {
      throw new BadRequestException(
        'Gateway payments must be refunded through POST /payments/:id/refund',
      );
    }
    assertRefundProtected(opts.idempotencyKey, expectedRefundedCents);
    const reason = opts.reason?.trim() || undefined;
    // Booking, invoice, payment, in that order; restarts if the payment moved meanwhile (R2, R3).
    const run = <R>(fn: (tx: Tx) => Promise<R>) => this.prisma.$transaction(fn, LOCKED_TX);
    const { updated, refundCents, already } = await inPaymentLocks(run, id, async (tx, p) => {
      if (p.status !== 'COMPLETED' && p.status !== 'PARTIALLY_REFUNDED') {
        throw new BadRequestException('Only a completed payment can be refunded');
      }
      const already = BigInt(p.refundedCents ?? 0);
      assertRefundBalanceUnchanged(already, expectedRefundedCents);
      const remaining = BigInt(p.amountCents) - already;
      if (remaining <= BigInt(0))
        throw new BadRequestException('Payment is already fully refunded');
      const refundCents = amount != null ? toCents(amount) : remaining;
      if (refundCents <= BigInt(0))
        throw new BadRequestException('Refund amount must be greater than zero');
      if (refundCents > remaining) {
        throw new BadRequestException(
          `Refund exceeds the refundable balance (${Number(remaining) / 100} ${p.currency})`,
        );
      }
      const totalRefunded = already + refundCents;
      const row = await tx.payment.update({
        where: { id },
        data: {
          status: (totalRefunded >= BigInt(p.amountCents)
            ? 'REFUNDED'
            : 'PARTIALLY_REFUNDED') as any,
          refundedCents: totalRefunded,
          refundedAt: new Date(),
        },
      });
      // Roll back the invoice and booking paid amounts by the refunded delta only.
      if (p.invoiceId) await this.adjustInvoicePaid(tx, p.invoiceId, tenantId, -refundCents);
      if (p.bookingId) await adjustBookingPaid(tx, p.bookingId, -refundCents);
      await tx.paymentTransaction.create({
        data: {
          tenantId,
          paymentId: id,
          provider: p.gateway,
          type: 'REFUNDED',
          amountCents: refundCents,
          currency: p.currency,
          status: row.status,
          message: reason?.slice(0, 400),
          actorId: opts.actor?.sub,
        },
      });
      return { updated: row, refundCents, already };
    });

    // Committed: from here on everything is best effort.
    await this.audit.log({
      tenantId,
      actorId: opts.actor?.sub,
      actorEmail: opts.actor?.email ?? undefined,
      action: 'UPDATE',
      namespace: 'finance',
      resource: 'payment',
      resourceId: id,
      beforeState: { refundedCents: Number(already) },
      afterState: { refundedCents: Number(updated.refundedCents), status: updated.status },
      metadata: { reason, refundedCents: Number(refundCents), manual: true },
    });
    try {
      const invoiceId = updated.invoiceId;
      if (invoiceId) {
        const inv2 = await this.prisma.invoice.findFirst({ where: { id: invoiceId, tenantId } });
        if (inv2) {
          await this.notifications.notifyMember(tenantId, inv2.createdBy, 'finance:payment:read', {
            actorUserId: opts.actor?.sub,
            type: 'PAYMENT_RECEIVED',
            title: 'Payment refunded',
            body: `${formatMoney(updated.currency, refundCents)} refunded on invoice ${inv2.invoiceRef}.`,
            link: `/finance/invoices/${invoiceId}`,
          });
        }
      }
    } catch {
      // The refund stands; only its notification is lost.
    }
    return this.normalizePayment(updated);
  }

  // ── Finance Manager dashboard stats ────────────────────────────────────
  async getDashboardStats(tenantId: string) {
    const customer = { tenantId, ...CUSTOMER_INVOICE };
    const [summary, statuses, overdue, recentPayments, financedBookings, plans, marketplace] = await Promise.all([
      this.getSummary(tenantId),
      this.prisma.invoice.groupBy({ by: ['status'], where: customer, _count: { _all: true } }),
      this.prisma.invoice.count({ where: { ...customer, ...overdueInvoice() } }),
      this.prisma.payment.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: { invoice: { select: { invoiceRef: true, issuedToName: true } } },
      }),
      this.prisma.invoice.count({ where: { tenantId, bookingId: { not: null } } }),
      this.prisma.budgetPlan.groupBy({
        by: ['status', 'currency'],
        where: { tenantId },
        _sum: { commissionCents: true },
        _count: { _all: true },
      }),
      // Card payments travelers made for this organization's marketplace bookings. Money under an
      // open dispute is still here; a hold waiting for its refund never counted (payment-money.ts).
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: {
          tenantId,
          listingBookingId: { not: null },
          OR: [
            { status: { in: ['COMPLETED', 'PARTIALLY_REFUNDED'] } },
            { status: 'DISPUTED', gatewayStatus: 'DISPUTE_OPEN', paidAt: { not: null } },
          ],
        },
        _sum: NET_SUM,
        _count: { _all: true },
      }),
    ]);
    const invoices = (...wanted: string[]) =>
      statuses.filter((g) => wanted.includes(g.status)).reduce((n, g) => n + g._count._all, 0);
    const invoiceCounts = {
      draft: invoices('DRAFT'),
      sent: invoices('ISSUED', 'SENT'),
      partial: invoices('PARTIALLY_PAID'),
      paid: invoices('PAID'),
      overdue,
    };
    const planCount = (...wanted: string[]) =>
      plans.filter((p) => !wanted.length || wanted.includes(p.status)).reduce((n, p) => n + p._count._all, 0);
    const commission = totalsByCurrency(
      plans
        .filter((p) => ['ACCEPTED', 'COMPLETED'].includes(p.status))
        .map((p) => ({ currency: p.currency, cents: p._sum.commissionCents, count: p._count._all })),
    );
    const received = totalsByCurrency(
      marketplace.map((m) => ({ currency: m.currency, cents: netCents(m._sum), count: m._count._all })),
    );
    const inCurrency = (totals: typeof commission, currency: string) =>
      totals.find((t) => t.currency === currency) ?? { amountCents: 0, count: 0 };
    const invoiced = new Map(summary.otherCurrencies.map((c) => [c.currency, c]));
    const others = [...new Set([...invoiced.keys(), ...commission.map((c) => c.currency), ...received.map((m) => m.currency)])]
      .filter((c) => c !== summary.currency)
      .sort(byCurrencyOrder);
    return {
      ...summary,
      otherCurrencies: others.map((currency) => ({
        collectedCents: 0,
        outstandingCents: 0,
        draftCents: 0,
        ...invoiced.get(currency),
        currency,
        commissionCents: inCurrency(commission, currency).amountCents,
        marketplaceCents: inCurrency(received, currency).amountCents,
      })),
      /** In every currency: these are numbers of invoices, not money. */
      invoiceCounts,
      partialCount: invoiceCounts.partial,
      overdueCount: invoiceCounts.overdue,
      sentCount: invoiceCounts.sent,
      financedBookings,
      budgetPlans: { total: planCount(), active: planCount('PROPOSED', 'ACCEPTED') },
      commissionEarnedCents: inCurrency(commission, summary.currency).amountCents,
      marketplace: {
        amountCents: inCurrency(received, summary.currency).amountCents,
        count: inCurrency(received, summary.currency).count,
      },
      recentTransactions: recentPayments.map((p: any) => ({
        id: p.id,
        amountCents: Number(p.amountCents),
        currency: p.currency,
        gateway: p.gateway,
        status: p.status,
        invoiceRef: p.invoice?.invoiceRef,
        counterparty:
          p.invoice?.issuedToName ?? (p.listingBookingId ? 'Marketplace booking' : undefined),
        paidAt: p.paidAt,
      })),
    };
  }

  // ── Budget Plans ───────────────────────────────────────────────────────
  private normalizePlan(p: any): any {
    if (!p) return p;
    return {
      ...p,
      totalBudgetCents: Number(p.totalBudgetCents ?? 0),
      hotelBudgetCents: Number(p.hotelBudgetCents ?? 0),
      transportBudgetCents: Number(p.transportBudgetCents ?? 0),
      visaBudgetCents: Number(p.visaBudgetCents ?? 0),
      packageBudgetCents: Number(p.packageBudgetCents ?? 0),
      otherBudgetCents: Number(p.otherBudgetCents ?? 0),
      commissionCents: Number(p.commissionCents ?? 0),
      commissionRate: p.commissionRate != null ? Number(p.commissionRate) : null,
    };
  }

  async findBudgetPlans(tenantId: string, query: any = {}) {
    const { status, page = 1, limit = 50 } = query;
    const where: any = { tenantId };
    if (status) where.status = status;
    const skip = (+page - 1) * +limit;
    const [items, total] = await Promise.all([
      this.prisma.budgetPlan.findMany({
        where,
        skip,
        take: +limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.budgetPlan.count({ where }),
    ]);
    return {
      items: items.map((p) => this.normalizePlan(p)),
      total,
      page: +page,
      limit: +limit,
      totalPages: Math.ceil(total / +limit),
    };
  }

  async findBudgetPlan(tenantId: string, id: string) {
    const p = await this.prisma.budgetPlan.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException('Budget plan not found');
    return this.normalizePlan(p);
  }

  private assertPlanDates(dateFrom?: string | Date | null, dateTo?: string | Date | null) {
    if (dateFrom && dateTo && new Date(dateTo).getTime() < new Date(dateFrom).getTime()) {
      throw new BadRequestException('The travel end date cannot be before the start date');
    }
  }

  async createBudgetPlan(tenantId: string, dto: any, createdBy?: string) {
    const status = String(dto.status ?? 'DRAFT').toUpperCase();
    if (!PLAN_INITIAL_STATUSES.includes(status)) {
      throw new BadRequestException(
        `A new budget plan starts as one of: ${PLAN_INITIAL_STATUSES.join(', ')}`,
      );
    }
    this.assertPlanDates(dto.dateFrom, dto.dateTo);
    const planRef = await this.references.next(tenantId, 'BP', async (ref) =>
      (await this.prisma.budgetPlan.count({ where: { tenantId, planRef: ref } })) > 0,
    );
    const hotel = toCents(dto.hotelBudget);
    const transport = toCents(dto.transportBudget);
    const visa = toCents(dto.visaBudget);
    const pkg = toCents(dto.packageBudget);
    const other = toCents(dto.otherBudget);
    const total =
      dto.totalBudget != null ? toCents(dto.totalBudget) : hotel + transport + visa + pkg + other;
    const commissionRate = dto.commissionRate != null ? Number(dto.commissionRate) : null;
    const commissionCents =
      dto.commission != null
        ? toCents(dto.commission)
        : commissionRate != null
          ? commissionOf(total, commissionRate)
          : BigInt(0);
    const plan = await this.prisma.budgetPlan.create({
      data: {
        tenantId,
        planRef,
        clientUserId: dto.clientUserId ?? null,
        clientName: dto.clientName ?? 'Client',
        clientType: String(dto.clientType ?? 'TRAVELER').toUpperCase(),
        requestId: dto.requestId ?? null,
        destination: dto.destination,
        dateFrom: dto.dateFrom ? new Date(dto.dateFrom) : null,
        dateTo: dto.dateTo ? new Date(dto.dateTo) : null,
        travelers: dto.travelers != null ? Number(dto.travelers) : 1,
        currency: String(dto.currency ?? 'SAR').toUpperCase(),
        totalBudgetCents: total,
        hotelBudgetCents: hotel,
        transportBudgetCents: transport,
        visaBudgetCents: visa,
        packageBudgetCents: pkg,
        otherBudgetCents: other,
        commissionRate: commissionRate ?? undefined,
        commissionCents,
        suggestedOptions: dto.suggestedOptions ?? [],
        finalPlan: dto.finalPlan ?? undefined,
        status,
        notes: dto.notes,
        createdBy: createdBy && createdBy.length === 36 ? createdBy : null,
      },
    });
    return this.normalizePlan(plan);
  }

  async updateBudgetPlan(tenantId: string, id: string, dto: any) {
    const current = await this.findBudgetPlan(tenantId, id);
    if (PLAN_TRANSITIONS[current.status]?.length === 0) {
      throw new BadRequestException(`A ${current.status} budget plan cannot be changed`);
    }
    const data: any = {};
    for (const k of ['clientName', 'destination', 'notes', 'suggestedOptions', 'finalPlan']) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.currency !== undefined) data.currency = String(dto.currency).toUpperCase();
    if (dto.clientType !== undefined) data.clientType = String(dto.clientType).toUpperCase();
    if (dto.status !== undefined) {
      const next = String(dto.status).toUpperCase();
      if (next !== current.status && !(PLAN_TRANSITIONS[current.status] ?? []).includes(next)) {
        throw new BadRequestException(
          `A budget plan cannot move from ${current.status} to ${next}`,
        );
      }
      data.status = next;
    }
    if (dto.travelers !== undefined) data.travelers = Number(dto.travelers);
    if (dto.dateFrom !== undefined) data.dateFrom = dto.dateFrom ? new Date(dto.dateFrom) : null;
    if (dto.dateTo !== undefined) data.dateTo = dto.dateTo ? new Date(dto.dateTo) : null;
    this.assertPlanDates(
      dto.dateFrom !== undefined ? dto.dateFrom : current.dateFrom,
      dto.dateTo !== undefined ? dto.dateTo : current.dateTo,
    );
    if (dto.hotelBudget !== undefined) data.hotelBudgetCents = toCents(dto.hotelBudget);
    if (dto.transportBudget !== undefined) data.transportBudgetCents = toCents(dto.transportBudget);
    if (dto.visaBudget !== undefined) data.visaBudgetCents = toCents(dto.visaBudget);
    if (dto.packageBudget !== undefined) data.packageBudgetCents = toCents(dto.packageBudget);
    if (dto.otherBudget !== undefined) data.otherBudgetCents = toCents(dto.otherBudget);
    if (dto.totalBudget !== undefined) data.totalBudgetCents = toCents(dto.totalBudget);
    else {
      // A total that was the sum of its parts follows them; one typed in by hand stays.
      const parts = ['hotelBudgetCents', 'transportBudgetCents', 'visaBudgetCents', 'packageBudgetCents', 'otherBudgetCents'] as const;
      const sum = (of: any) => parts.reduce((n, k) => n + BigInt(of[k] ?? 0), BigInt(0));
      const changed = sum({ ...current, ...data });
      if (BigInt(current.totalBudgetCents) === sum(current) && changed !== sum(current)) data.totalBudgetCents = changed;
    }
    if (dto.commissionRate !== undefined)
      data.commissionRate = dto.commissionRate != null ? Number(dto.commissionRate) : null;
    if (dto.commission !== undefined) {
      data.commissionCents = toCents(dto.commission);
    } else if (dto.commissionRate !== undefined || data.totalBudgetCents !== undefined) {
      // Commission follows the rate: recompute it whenever the rate or the total changes. One agreed
      // as a fixed amount has no rate and stays when only the total changes.
      const rate = dto.commissionRate !== undefined ? dto.commissionRate : current.commissionRate;
      const total = data.totalBudgetCents ?? BigInt(current.totalBudgetCents);
      if (rate != null) data.commissionCents = commissionOf(total, Number(rate));
      else if (dto.commissionRate === null) data.commissionCents = BigInt(0);
    }
    const plan = await this.prisma.budgetPlan.update({ where: { id }, data });
    return this.normalizePlan(plan);
  }

  /** "Delete" cancels the plan; a completed plan is kept as it is. */
  async deleteBudgetPlan(tenantId: string, id: string) {
    const current = await this.findBudgetPlan(tenantId, id);
    if (current.status === 'CANCELLED') return current;
    if (current.status === 'COMPLETED')
      throw new BadRequestException('A completed budget plan cannot be cancelled');
    return this.normalizePlan(
      await this.prisma.budgetPlan.update({ where: { id }, data: { status: 'CANCELLED' } }),
    );
  }
}
