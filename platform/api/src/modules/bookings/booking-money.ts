import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

/**
 * Money on an operator booking is server-owned.
 *
 * `paidAmountCents` starts at the deposit recorded when the booking is created
 * and afterwards moves only with money events on payments linked to the
 * booking (a manual or card payment on its invoice, a gateway payment against
 * the booking, a refund). Nobody types a paid amount in.
 *
 * The payment-phase statuses PARTIALLY_PAID / FULLY_PAID are derived from that
 * amount the same way invoice PAID / PARTIALLY_PAID are derived from recorded
 * payments, so a booking can never be marked paid from the browser.
 */
export const PAYMENT_PHASE_STATUSES = [
  'DRAFT',
  'CONFIRMED',
  'PARTIALLY_PAID',
  'FULLY_PAID',
] as const;

/** Statuses only the server sets, from money events. */
export const DERIVED_BOOKING_STATUSES = ['PARTIALLY_PAID', 'FULLY_PAID', 'REFUNDED'] as const;

/**
 * Manual lifecycle moves (PUT /bookings/:id/status). Cancellation has its own
 * endpoint and capability; derived statuses are never offered.
 */
export const BOOKING_STATUS_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['CONFIRMED'],
  CONFIRMED: ['DRAFT', 'VISA_PROCESSING'],
  PARTIALLY_PAID: ['VISA_PROCESSING'],
  FULLY_PAID: ['VISA_PROCESSING', 'TRAVELING'],
  VISA_PROCESSING: ['TRAVELING'],
  TRAVELING: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
  REFUNDED: [],
};

/** The status a booking should have once its paid amount changed. */
export function derivedBookingStatus(
  current: string,
  paidCents: bigint,
  totalCents: bigint,
  deltaCents: bigint,
): string {
  if ((PAYMENT_PHASE_STATUSES as readonly string[]).includes(current)) {
    if (totalCents > BigInt(0) && paidCents >= totalCents) return 'FULLY_PAID';
    if (paidCents > BigInt(0)) return 'PARTIALLY_PAID';
    return current === 'PARTIALLY_PAID' || current === 'FULLY_PAID' ? 'CONFIRMED' : current;
  }
  // A cancelled booking whose money has all been returned is refunded.
  if (current === 'CANCELLED' && deltaCents < BigInt(0) && paidCents <= BigInt(0))
    return 'REFUNDED';
  return current;
}

/** The columns `netCents` needs, for a `select` or a `_sum`. */
export const NET_SUM = { amountCents: true, refundedCents: true, chargebackCents: true } as const;

/** Money a payment (or a sum of payments) still holds: what was captured, less refunds and lost disputes. */
export function netCents(p: {
  amountCents?: bigint | null;
  refundedCents?: bigint | null;
  chargebackCents?: bigint | null;
}): bigint {
  return BigInt(p.amountCents ?? 0) - BigInt(p.refundedCents ?? 0) - BigInt(p.chargebackCents ?? 0);
}

/** Currency codes stored before they were normalised may be in lower case: `sar` is `SAR`. */
export const sameCurrency = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
export const currencyIs = (currency: string) => ({ equals: currency, mode: 'insensitive' as const });

/** Captured money that has not been fully returned. */
const SETTLED_STATUSES = ['COMPLETED', 'PARTIALLY_REFUNDED'];
/** Invoice states that take no more money; a booking's customer invoice in one of them is replaced. */
const CLOSED_INVOICE_STATUSES = ['VOID', 'CANCELLED'];

/**
 * The lock a booking's money moves under: payment attempts against the booking are opened,
 * settled and closed under it (PaymentsService.targetLockKey), and the booking's customer
 * invoice is created under it, so a capture and an invoice creation never interleave.
 */
export const bookingMoneyLockKey = (bookingId: string) => `pay:booking:${bookingId}`;

export async function lockBookingMoney(tx: Prisma.TransactionClient, bookingId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${bookingMoneyLockKey(bookingId)}, 0))`;
}

/** A payment moved onto another invoice between its read and its locks; the transaction restarts. */
class PaymentMovedMeanwhile extends Error {}

/**
 * The one lock order every money event on a payment takes (R2, R3): the payment's booking
 * (`lockBookingMoney`, which generate-invoice and settle take too), then the invoice row it is
 * on, then its own row. The payment is read again under the booking lock, so the invoice locked
 * is the one it is on; it can only have moved if it has no booking, and then the transaction
 * restarts rather than adjust an invoice it does not hold (see `inPaymentLocks`).
 */
async function lockPaymentMoney(tx: Prisma.TransactionClient, paymentId: string) {
  const first = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (first.bookingId) await lockBookingMoney(tx, first.bookingId);
  const placed = first.bookingId ? await tx.payment.findUniqueOrThrow({ where: { id: paymentId } }) : first;
  if (placed.invoiceId) {
    await tx.$executeRaw`SELECT 1 FROM plugin_finance.invoices WHERE id = ${placed.invoiceId}::uuid FOR UPDATE`;
  }
  await tx.$executeRaw`SELECT 1 FROM plugin_finance.payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
  const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (payment.invoiceId !== placed.invoiceId || payment.bookingId !== first.bookingId) {
    throw new PaymentMovedMeanwhile();
  }
  return payment;
}

/**
 * Run `body` in a transaction (`run` opens it) holding the payment's money locks, with the
 * payment as read under them. Restarts, at most twice, when the payment moved meanwhile.
 */
export async function inPaymentLocks<T>(
  run: <R>(fn: (tx: Prisma.TransactionClient) => Promise<R>) => Promise<R>,
  paymentId: string,
  body: (tx: Prisma.TransactionClient, payment: Awaited<ReturnType<typeof lockPaymentMoney>>) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run(async (tx) => body(tx, await lockPaymentMoney(tx, paymentId)));
    } catch (err) {
      if (!(err instanceof PaymentMovedMeanwhile)) throw err;
      if (attempt >= 3) throw new ConflictException('This payment moved to another invoice meanwhile. Try again.');
    }
  }
}

/**
 * The booking's live customer invoice: CUSTOMER, neither void nor cancelled. There is at most
 * one (unique index `invoices_one_live_customer_per_booking`). Supplier invoices and credit
 * notes that mention the booking are never it.
 */
export const liveCustomerInvoiceWhere = (tenantId: string, bookingId: string): Prisma.InvoiceWhereInput => ({
  tenantId,
  bookingId,
  type: 'CUSTOMER',
  status: { notIn: CLOSED_INVOICE_STATUSES as any },
});

/** A cancelled booking takes no new customer invoice: its deposit waits for a refund. */
export async function assertBookingInvoiceable(
  db: Pick<Prisma.TransactionClient, 'booking'>,
  tenantId: string,
  bookingId: string,
) {
  const booking = await db.booking.findFirst({ where: { id: bookingId, tenantId }, select: { status: true } });
  if (booking && ['CANCELLED', 'REFUNDED'].includes(booking.status)) {
    throw new BadRequestException(`A ${booking.status} booking cannot be invoiced`);
  }
}

/**
 * Disputed money still counts as paid on the booking but not on an invoice, so a new invoice
 * would ask for it again, and winning the dispute would then mean paid twice.
 */
export async function assertNoOpenDispute(
  db: Pick<Prisma.TransactionClient, 'payment'>,
  tenantId: string,
  bookingId: string,
) {
  const disputed = await db.payment.count({
    where: { tenantId, bookingId, status: 'DISPUTED' as any, gatewayStatus: 'DISPUTE_OPEN' },
  });
  if (disputed) {
    throw new ConflictException('A payment on this booking is under dispute. Resolve the dispute before invoicing it.');
  }
}

/**
 * Put the booking's money onto its new customer invoice, inside the caller's transaction and
 * under `lockBookingMoney`, and return the invoice's paid total.
 *
 *  - Settled payments of the booking in the invoice's currency that are on no invoice, or on a
 *    customer invoice that was voided or cancelled, move to it. The invoice they leave stops
 *    counting them.
 *  - Money the booking records as paid that no settled payment in that currency backs (older
 *    bookings, whose deposit was never written as a payment) is written as a `booking_deposit`
 *    payment on the invoice, so a card payment can never collect it a second time.
 *  - Every move and every carried deposit is written to the payment ledger (B13).
 *
 * Money in another currency stays where it is: it neither moves nor counts as backing (B7).
 */
export async function moveBookingMoneyOntoInvoice(
  tx: Prisma.TransactionClient,
  args: {
    tenantId: string;
    bookingId: string;
    bookingRef: string;
    paidAmountCents: bigint;
    currency: string;
    invoiceId: string;
    actorId?: string;
  },
): Promise<bigint> {
  const { tenantId, bookingId, invoiceId } = args;
  const currency = args.currency.toUpperCase();
  const settled = { in: SETTLED_STATUSES as any };
  const replaced = { status: { in: CLOSED_INVOICE_STATUSES as any }, type: 'CUSTOMER', currency: currencyIs(currency) };
  const moving = await tx.payment.findMany({
    where: { tenantId, bookingId, currency: currencyIs(currency), status: settled, OR: [{ invoiceId: null }, { invoice: replaced }] },
    select: { id: true, invoiceId: true, gateway: true, ...NET_SUM },
    orderBy: { createdAt: 'asc' },
  });
  // Same order as refunds and manual bookkeeping: the invoice row, then its payments.
  const left = [...new Set(moving.map((p) => p.invoiceId).filter((id): id is string => !!id))].sort();
  for (const id of left) {
    await tx.$executeRaw`SELECT 1 FROM plugin_finance.invoices WHERE id = ${id}::uuid FOR UPDATE`;
  }
  if (moving.length) {
    await tx.payment.updateMany({ where: { id: { in: moving.map((p) => p.id) } }, data: { invoiceId } });
    await tx.paymentTransaction.createMany({
      data: moving.map((p) => ({
        tenantId,
        paymentId: p.id,
        provider: p.gateway,
        type: 'MOVED_TO_INVOICE',
        amountCents: netCents(p),
        currency,
        status: 'MOVED',
        message: p.invoiceId
          ? 'moved from a voided or cancelled invoice onto its replacement'
          : 'moved from the booking onto its invoice',
        payload: { fromInvoiceId: p.invoiceId, toInvoiceId: invoiceId, bookingId },
        actorId: args.actorId,
      })),
    });
  }
  for (const id of left) {
    const rest = await tx.payment.aggregate({
      where: { invoiceId: id, status: settled },
      _sum: NET_SUM,
    });
    await tx.invoice.update({
      where: { id },
      data: { paidCents: netCents(rest._sum) },
    });
  }
  const backed = await tx.payment.aggregate({
    where: { tenantId, bookingId, currency: currencyIs(currency), status: settled },
    _sum: NET_SUM,
  });
  const carried =
    args.paidAmountCents - netCents(backed._sum);
  if (carried > BigInt(0)) {
    const deposit = await tx.payment.create({
      data: {
        tenantId,
        invoiceId,
        bookingId,
        amountCents: carried,
        currency,
        gateway: 'booking_deposit',
        gatewayRef: args.bookingRef,
        status: 'COMPLETED',
        paidAt: new Date(),
        idempotencyKey: `deposit-${bookingId}-${randomUUID()}`,
      },
    });
    await tx.paymentTransaction.create({
      data: {
        tenantId,
        paymentId: deposit.id,
        provider: 'booking_deposit',
        type: 'DEPOSIT_CARRIED',
        amountCents: carried,
        currency,
        status: 'COMPLETED',
        message: 'money the booking recorded as paid, carried onto its invoice',
        payload: { toInvoiceId: invoiceId, bookingId },
        actorId: args.actorId,
      },
    });
  }
  const onInvoice = await tx.payment.aggregate({
    where: { invoiceId, status: settled },
    _sum: NET_SUM,
  });
  const paid = netCents(onInvoice._sum);
  return paid < BigInt(0) ? BigInt(0) : paid;
}

/**
 * The booking whose paid amount money on this invoice moves, or null. Only a customer invoice
 * in the booking's own currency does: paying a supplier's invoice is money going out, and
 * cents of another currency cannot be added to the booking's total. A payment opened on any
 * other invoice carries no `bookingId`, so nothing that later happens to it touches the booking.
 */
export async function bookingCreditedByInvoice(
  db: Pick<Prisma.TransactionClient, 'booking'>,
  inv: { tenantId: string; bookingId: string | null; type: string; currency: string },
): Promise<string | null> {
  if (!inv.bookingId || inv.type !== 'CUSTOMER') return null;
  const booking = await db.booking.findFirst({
    where: { id: inv.bookingId, tenantId: inv.tenantId },
    select: { currency: true },
  });
  return booking && sameCurrency(booking.currency, inv.currency) ? inv.bookingId : null;
}

type BookingMoneyClient = Pick<Prisma.TransactionClient, 'booking'>;

/**
 * Apply one money event to a booking. Call it inside the transaction that
 * records the event so the booking can never drift from its payments.
 */
export async function adjustBookingPaid(
  db: BookingMoneyClient,
  bookingId: string,
  deltaCents: bigint,
) {
  if (deltaCents === BigInt(0)) return;
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    select: { status: true, paidAmountCents: true, totalAmountCents: true },
  });
  if (!booking) return;
  let paid = BigInt(booking.paidAmountCents) + deltaCents;
  if (paid < BigInt(0)) paid = BigInt(0);
  const status = derivedBookingStatus(
    String(booking.status),
    paid,
    BigInt(booking.totalAmountCents),
    deltaCents,
  );
  await db.booking.update({
    where: { id: bookingId },
    data: {
      paidAmountCents: paid,
      ...(status !== booking.status ? { status: status as any } : {}),
    },
  });
}
