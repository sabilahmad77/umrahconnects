import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentStatus } from '@prisma/client';
import { requireId } from '../../common/tenant-scope';
import { SystemScoped } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import { MailMessage, MailService } from '../mail/mail.service';
import { WaitingMailService } from '../mail/waiting-mail.service';
import { bookingMoney, capturedCents, isHeldForRefund, UNCOUNTED_HOLDS } from './payment-money';
import { receiptEmail, ReceiptReason } from './receipt-email';

export type ReceiptEntryKind = 'PAYMENT' | 'HELD_PAYMENT' | 'REFUND' | 'REFUND_FAILED' | 'DISPUTE_LOST';

/** What a traveler paid for one marketplace booking and got back. A receipt, not a tax invoice. */
export interface BookingReceipt {
  bookingId: string;
  reference: string;
  bookingStatus: string;
  bookedAt: string;
  listingName: string;
  startDate: string | null;
  endDate: string | null;
  partySize: number;
  customerName: string;
  seller: { name: string; organizationName: string | null };
  currency: string;
  totalCents: number;
  /** Received for the booking, net of refunds and lost disputes. */
  paidCents: number;
  refundedCents: number;
  heldCents: number;
  /** Every movement of the traveler's money, oldest first. */
  entries: { kind: ReceiptEntryKind; at: string; amountCents: number; currency: string }[];
}

/** Ledger rows that moved money back to the traveler, or failed to. */
const LEDGER_KINDS: Record<string, ReceiptEntryKind> = {
  REFUNDED: 'REFUND',
  REFUND_SYNCED: 'REFUND',
  REFUND_FAILED: 'REFUND_FAILED',
  DISPUTE_LOST: 'DISPUTE_LOST',
};

/** The ledger rows a customer gets an email about. */
const RECEIPT_REASONS: Record<string, ReceiptReason | undefined> = {
  CAPTURED: 'payment',
  REFUNDED: 'refund',
  REFUND_SYNCED: 'refund',
  REFUND_FAILED: 'refund-failed',
};

const CAPTURED: PaymentStatus[] = [PaymentStatus.COMPLETED, PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED, PaymentStatus.DISPUTED];

@Injectable()
export class ReceiptsService {
  private readonly logger = new Logger(ReceiptsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly waitingMail: WaitingMailService,
    private readonly config: ConfigService,
  ) {
    waitingMail.define('RECEIPT', (userId, ledgerRowId) => this.compose(userId, ledgerRowId));
  }

  /** The receipt of the traveler's own booking; 404 for anyone else's, and while nothing was paid. */
  // The payments belong to the seller's organization, so the traveler reads them through this scope.
  @SystemScoped('payments.traveler-checkout')
  async forTraveler(userId: string, listingBookingId: string): Promise<BookingReceipt> {
    const booking = await this.prisma.listingBooking.findFirst({
      where: { id: requireId(listingBookingId, 'Booking'), customerUserId: userId },
      include: { listing: { select: { name: true, vendor: { select: { name: true, tenantId: true } } } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    const payments = (
      await this.prisma.payment.findMany({
        where: { listingBookingId: booking.id, status: { in: CAPTURED } },
        orderBy: { createdAt: 'asc' },
      })
    ).filter((p) => p.paidAt || isHeldForRefund(p) || UNCOUNTED_HOLDS.includes(p.gatewayStatus ?? ''));
    if (!payments.length) throw new NotFoundException('Nothing has been paid for this booking yet');

    const [ledger, organization] = await Promise.all([
      this.prisma.paymentTransaction.findMany({
        where: { paymentId: { in: payments.map((p) => p.id) }, type: { in: Object.keys(LEDGER_KINDS) }, amountCents: { gt: 0 } },
      }),
      this.prisma.tenant.findUnique({ where: { id: payments[0].tenantId }, select: { name: true } }),
    ]);
    const money = bookingMoney(payments);
    const entries = [
      ...payments.map((p) => ({
        kind: (UNCOUNTED_HOLDS.includes(p.gatewayStatus ?? '') ? 'HELD_PAYMENT' : 'PAYMENT') as ReceiptEntryKind,
        at: (p.paidAt ?? p.createdAt).toISOString(),
        amountCents: Number(capturedCents(p)),
        currency: p.capturedCurrency ?? p.currency,
      })),
      ...ledger.map((t) => ({
        kind: LEDGER_KINDS[t.type],
        at: t.createdAt.toISOString(),
        amountCents: Number(t.amountCents),
        currency: t.currency,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at));

    const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
    return {
      bookingId: booking.id,
      reference: booking.id.slice(0, 8).toUpperCase(),
      bookingStatus: booking.status,
      bookedAt: booking.createdAt.toISOString(),
      listingName: booking.listing.name,
      startDate: day(booking.startDate),
      endDate: day(booking.endDate),
      partySize: booking.partySize,
      customerName: booking.customerName,
      seller: { name: booking.listing.vendor.name, organizationName: organization?.name ?? null },
      currency: booking.currency,
      totalCents: Number(booking.totalAmountCents),
      paidCents: money.paidCents,
      refundedCents: money.refundedCents,
      heldCents: money.heldCents,
      entries,
    };
  }

  /**
   * Emails the customer a receipt for one ledger row of a marketplace booking, through the stored
   * queue. The money is already recorded, so nothing here may fail that. The same receipt stays
   * available on the website.
   */
  async email(customerUserId: string, ledgerRowId: string): Promise<void> {
    if (!this.mail.status.configured) return;
    await this.waitingMail.add('RECEIPT', customerUserId, ledgerRowId).catch((error: Error) =>
      this.logger.warn(`receipt email for ledger row ${ledgerRowId} was not stored: ${error.message}`),
    );
  }

  /** Written when it is sent. Only a confirmed address gets it, since it names the booking. */
  @SystemScoped('payments.traveler-checkout')
  async compose(userId: string, ledgerRowId: string): Promise<MailMessage | null> {
    const row = await this.prisma.paymentTransaction.findUnique({ where: { id: ledgerRowId } });
    const reason = row && RECEIPT_REASONS[row.type];
    if (!reason) return null;
    const payment = await this.prisma.payment.findUnique({ where: { id: row.paymentId } });
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, status: 'ACTIVE', emailVerifiedAt: { not: null } },
      select: { email: true, locale: true, timezone: true },
    });
    if (!payment?.listingBookingId || !user?.email) return null;
    const receipt = await this.forTraveler(userId, payment.listingBookingId);
    const web = (this.config.get<string>('WEB_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
    const moved = { reason, amountCents: Number(row.amountCents), currency: payment.capturedCurrency ?? payment.currency };
    return { to: user.email, ...receiptEmail(user, receipt, moved, `${web}/my-bookings?receipt=${receipt.bookingId}`) };
  }
}
