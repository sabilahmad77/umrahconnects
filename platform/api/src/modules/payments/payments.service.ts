import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Payment, PaymentStatus, PaymentWebhookEvent, Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { currentDbContext, SystemScoped } from '../../prisma/db-context';
import { formatMoney } from '../../common/display';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../audit/audit.service';
import {
  adjustBookingPaid,
  bookingCreditedByInvoice,
  currencyIs,
  inPaymentLocks,
  liveCustomerInvoiceWhere,
  lockBookingMoney,
  NET_SUM,
  netCents,
  sameCurrency,
} from '../bookings/booking-money';
import { IDEMPOTENCY_RETENTION_MS } from '../../common/idempotency/idempotency.interceptor';
import { requireId } from '../../common/tenant-scope';
import {
  CancelResult,
  CaptureResult,
  PaymentProvider,
  RefundResult,
  WebhookVerification,
} from './providers/payment-provider';
import {
  AMOUNT_MISMATCH,
  bookingMoney,
  CAPTURED_AFTER_CANCEL,
  capturedCents,
  countsTowardsTarget,
  isHeldForRefund,
  ListingBookingMoney,
  UNCOUNTED_HOLDS,
} from './payment-money';
import { ReceiptsService } from './receipts.service';
import { SandboxProvider } from './providers/sandbox.provider';
import { StripeProvider } from './providers/stripe.provider';
import { assertRefundBalanceUnchanged, assertRefundProtected } from './refund-balance';

export interface PayActor {
  sub?: string;
  email?: string | null;
  tenantId?: string;
}

/** What a payer's browser receives about its checkout. Never card data, never stored secrets. */
export interface CheckoutView {
  paymentId: string;
  listingBookingId: string | null;
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  provider: string;
  providerStatus: string | null;
  failureReason: string | null;
  paidAt: Date | null;
  createdAt: Date;
  resumed: boolean;
  /** Only while the attempt can still be paid, only in the response to its owner. */
  clientSecret?: string;
  publishableKey: string | null;
  bookingStatus?: string;
  bookingPaymentStatus?: string;
}

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

/** Waiting for the payer or the provider. */
const OPEN: PaymentStatus[] = [
  PaymentStatus.PENDING,
  PaymentStatus.PROCESSING,
  PaymentStatus.AUTHORIZED,
];
/** Captured money that has not been fully returned. */
const SETTLED: PaymentStatus[] = [PaymentStatus.COMPLETED, PaymentStatus.PARTIALLY_REFUNDED];
/** A captured (or held) payment never goes back through capture. */
const CAPTURE_FINAL: PaymentStatus[] = [
  PaymentStatus.COMPLETED,
  PaymentStatus.REFUNDED,
  PaymentStatus.PARTIALLY_REFUNDED,
  PaymentStatus.DISPUTED,
];
/** Gateways the payments module drives; everything else is manual bookkeeping. */
export const PROVIDER_GATEWAYS = new Set(['sandbox', 'stripe']);

/** Booking states (marketplace and operator) that take no more money. */
const CLOSED_BOOKING = ['CANCELLED', 'REFUNDED'];
/** Invoice states that take no more money. */
const CLOSED_INVOICE = ['VOID', 'CANCELLED'];

type RedactableCustomer = { id: string; provider: string; providerCustomerId: string; livemode: boolean };

/** Raised inside a serialised section when a provider refuses to cancel an open attempt. */
class AttemptStillLive extends Error {
  constructor(
    readonly payment: Payment,
    readonly state?: CaptureResult,
  ) {
    super('open payment attempt could not be cancelled at the provider');
  }
}

/** Payment attempts are serialised per paid record while they are opened or refunded. */
const LOCKED_TX = { maxWait: 10_000, timeout: 45_000 };
/**
 * R4: how long a refund attempt may stay unanswered before a later refund may close it as
 * never made: longer than any request that could still be sending it (transaction waits,
 * provider timeouts and retries).
 */
const REFUND_ATTEMPT_GRACE_MS = 5 * 60_000;
/**
 * Each new attempt holds a database connection while it waits for the provider. After one could not
 * connect, the next ones are refused at once, so an outage there cannot use up the API's connections.
 */
const PROVIDER_OUTAGE_PAUSE_MS = 30_000;
/** GET-driven reconciliation asks the provider at most this often per payment. */
const SYNC_INTERVAL_MS = 4_000;
/** A crashed webhook worker may be taken over after this bounded lease. */
const WEBHOOK_PROCESSING_LEASE_MS = 2 * 60 * 1000;

/**
 * Money counted as received: settled payments, plus captured payments under an
 * open dispute (a chargeback is not lost until the dispute closes).
 */
function receivedWhere(where: Prisma.PaymentWhereInput): Prisma.PaymentWhereInput {
  return {
    AND: [
      where,
      {
        OR: [
          { status: { in: SETTLED } },
          { status: PaymentStatus.DISPUTED, paidAt: { not: null }, gatewayStatus: 'DISPUTE_OPEN' },
        ],
      },
    ],
  };
}

/** Provider error text can echo credentials; keep them out of the logs. */
function redact(message: unknown): string {
  return String(message ?? '').replace(
    /\b(sk|rk|pk|whsec)_(test_|live_)?[A-Za-z0-9_]+/g,
    '[redacted-key]',
  );
}

const MONEY_NEWS = {
  received: { team: 'Payment received', customer: 'Your payment was received', verb: 'received', hint: '' },
  refunded: { team: 'Refund made', customer: 'A refund was made to you', verb: 'refunded', hint: ' Your bank can take several days to show it.' },
  'refund-failed': {
    team: 'A refund did not go through', customer: 'A refund did not go through', verb: 'could not be paid back',
    hint: ' Contact the seller, who can make it again.',
  },
} as const;

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly providers = new Map<string, PaymentProvider>();
  private readonly lastSync = new Map<string, number>();
  private providerOutageUntil = 0;
  readonly stripe: StripeProvider;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private audit: AuditService,
    private notifications: NotificationsService,
    private receipts: ReceiptsService,
  ) {
    // The sandbox gateway never exists in production: it settles without moving money.
    if (
      !this.isProduction &&
      this.config.get<string>('PAYMENT_SANDBOX_ENABLED', 'true') !== 'false'
    ) {
      const secret =
        this.config.get<string>('SANDBOX_WEBHOOK_SECRET') ?? randomBytes(32).toString('hex');
      const sandbox = new SandboxProvider(secret);
      this.providers.set(sandbox.name, sandbox);
    }
    this.stripe = new StripeProvider({
      secretKey: this.config.get<string>('STRIPE_SECRET_KEY'),
      webhookSecret: this.config.get<string>('STRIPE_WEBHOOK_SECRET'),
      publishableKey: this.config.get<string>('STRIPE_PUBLISHABLE_KEY'),
    });
    this.providers.set(this.stripe.name, this.stripe);
  }

  private get isProduction() {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  get defaultProviderName(): string {
    return (
      this.config.get<string>('PAYMENT_PROVIDER') ?? (this.isProduction ? 'none' : 'sandbox')
    ).toLowerCase();
  }

  /** The active provider. Clients cannot pick a different gateway. */
  activeProvider(requested?: string): PaymentProvider {
    const key = this.defaultProviderName;
    if (requested && requested.toLowerCase() !== key) {
      throw new BadRequestException(`Payment provider "${requested}" is not active`);
    }
    const p = this.providers.get(key);
    if (!p)
      throw new ServiceUnavailableException('Online payments are not enabled on this deployment');
    this.requireConfigured(p);
    return p;
  }

  /** Provider that processed an existing payment (it may differ from today's active one). */
  private providerFor(name: string): PaymentProvider {
    if (!PROVIDER_GATEWAYS.has(String(name).toLowerCase())) {
      throw new BadRequestException(
        'This is a manually recorded payment. Manage it from the finance payments list instead.',
      );
    }
    const p = this.providers.get(name.toLowerCase());
    if (!p) throw new ServiceUnavailableException(`Payment provider "${name}" is not available`);
    this.requireConfigured(p);
    return p;
  }

  /**
   * What the UI shows so nobody assumes a live gateway that isn't there. Which
   * settings are missing is deployment detail: only callers who administer
   * payments (`withConfigDetail`) see it; everyone else learns configured or not.
   */
  providerStatus(withConfigDetail = false) {
    return {
      active: this.defaultProviderName,
      providers: [...this.providers.values()].map((p) => ({
        name: p.name,
        configured: p.isConfigured(),
        ...(withConfigDetail ? { missing: p.missingConfig() } : {}),
        sandbox: p.name === 'sandbox',
        ...(p.name === 'stripe'
          ? { publishableKey: this.stripe.publishableKey ?? null, testMode: this.stripe.testMode }
          : {}),
      })),
    };
  }

  private requireConfigured(p: PaymentProvider) {
    if (!p.isConfigured()) {
      // The missing setting names go to the server log, never to the caller.
      this.logger.warn(
        `Payment provider "${p.name}" is not configured. Missing: ${p.missingConfig().join(', ')}`,
      );
      throw new ServiceUnavailableException(
        `Payment provider "${p.name}" is not configured on this deployment`,
      );
    }
  }

  /**
   * A provider call whose failure (network, credentials, rejected request) must
   * reach the caller as "try again later", not as an internal error.
   */
  private async viaProvider<T>(what: string, fn: () => Promise<T>): Promise<T> {
    const unreachable = 'The payment provider could not be reached. Try again.';
    if (Date.now() < this.providerOutageUntil) throw new ServiceUnavailableException(unreachable);
    try {
      return await fn();
    } catch (err) {
      if (err instanceof HttpException) throw err;
      if ((err as { type?: string }).type === 'StripeConnectionError') {
        this.providerOutageUntil = Date.now() + PROVIDER_OUTAGE_PAUSE_MS;
      }
      this.logger.error(
        `Payment provider call failed (${what}): ${redact((err as Error).message)}`,
      );
      throw new ServiceUnavailableException(unreachable);
    }
  }

  // ── ledger & locks ─────────────────────────────────────────────────────

  private async record(
    db: Db,
    tenantId: string,
    paymentId: string,
    provider: string,
    type: string,
    fields: Partial<{
      amountCents: bigint;
      currency: string;
      providerRef: string;
      status: string;
      message: string;
      payload: unknown;
      actorId: string;
    }> = {},
  ) {
    return db.paymentTransaction.create({
      data: {
        tenantId,
        paymentId,
        provider,
        type,
        amountCents: fields.amountCents ?? BigInt(0),
        currency: fields.currency ?? 'SAR',
        providerRef: fields.providerRef,
        status: fields.status,
        message: fields.message?.slice(0, 400),
        payload: (fields.payload ?? {}) as Prisma.InputJsonValue,
        actorId: fields.actorId,
      },
    });
  }

  /** Serialises work on one paid record (invoice, booking, listing booking) for this transaction. */
  private async lockKey(tx: Tx, key: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  /**
   * Row lock on one invoice for this transaction: the lock manual bookkeeping
   * (FinanceService) moves money on an invoice under. Everything that recomputes an
   * invoice's paid total takes it before reading the payments it sums, and always before
   * any payment row lock, so two money events on one invoice never both write from a
   * stale sum (B10) and never deadlock.
   */
  private async lockInvoiceRow(tx: Tx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM plugin_finance.invoices WHERE id = ${id}::uuid FOR UPDATE`;
  }


  /**
   * The lock a payment's attempts are opened under (`createIntent` / `createCheckout`)
   * — settling and closing take it too, so a capture and a cancellation of the same
   * record can never interleave.
   */
  private targetLockKey(p: {
    invoiceId: string | null;
    bookingId: string | null;
    listingBookingId: string | null;
  }): string | null {
    if (p.listingBookingId) return `checkout:${p.listingBookingId}`;
    if (p.invoiceId) return `pay:invoice:${p.invoiceId}`;
    if (p.bookingId) return `pay:booking:${p.bookingId}`;
    return null;
  }

  /**
   * Why the record a payment pays for no longer takes money — a cancelled or
   * refunded booking, a void or cancelled invoice — or null while it still does.
   */
  private async closedTarget(
    db: Db,
    p: { invoiceId: string | null; bookingId: string | null; listingBookingId: string | null },
  ): Promise<string | null> {
    if (p.listingBookingId) {
      const lb = await db.listingBooking.findUnique({
        where: { id: p.listingBookingId },
        select: { status: true },
      });
      if (lb && CLOSED_BOOKING.includes(lb.status))
        return `the booking was ${lb.status.toLowerCase()}`;
    }
    let bookingId = p.bookingId;
    if (p.invoiceId) {
      const inv = await db.invoice.findUnique({
        where: { id: p.invoiceId },
        select: { status: true, bookingId: true },
      });
      // A payment that does not count towards the invoice's booking still closes with it.
      bookingId ??= inv?.bookingId ?? null;
      if (inv && CLOSED_INVOICE.includes(String(inv.status))) {
        return inv.status === 'VOID' ? 'the invoice was voided' : 'the invoice was cancelled';
      }
    }
    if (bookingId) {
      const b = await db.booking.findUnique({
        where: { id: bookingId },
        select: { status: true },
      });
      if (b && CLOSED_BOOKING.includes(String(b.status))) {
        return `the booking was ${String(b.status).toLowerCase()}`;
      }
    }
    return null;
  }

  /**
   * Close every attempt still open under `where`, inside the caller's serialised
   * section: each one is invalidated at its provider first, so it can never be
   * paid afterwards, and only then marked FAILED. An attempt the provider can no
   * longer cancel (it is processing or already paid) aborts the caller's
   * transaction with `AttemptStillLive`.
   *
   * An attempt whose gateway this deployment cannot reach at all (not installed or
   * not configured) is closed on our side only; if it is paid anyway, `settle`
   * holds that money for a refund because the record is closed.
   */
  private async closeOpenAttemptsTx(
    tx: Tx,
    where: Prisma.PaymentWhereInput,
    reason: string,
    actor?: PayActor,
  ): Promise<Payment[]> {
    const open = await tx.payment.findMany({
      where: { AND: [where, { status: { in: OPEN } }] },
      orderBy: { createdAt: 'asc' },
    });
    const closed: Payment[] = [];
    for (const attempt of open) {
      const provider = this.providers.get(String(attempt.gateway).toLowerCase());
      let note = '';
      if (!attempt.gatewayRef) note = ' (no intent had been opened at the provider)';
      else if (!provider?.isConfigured())
        note = ' (closed here only: its gateway is not reachable from this deployment)';
      if (provider?.isConfigured() && attempt.gatewayRef) {
        let res: CancelResult;
        try {
          res = await provider.cancel(attempt.gatewayRef);
        } catch (err) {
          this.logger.warn(
            `Cancel of payment ${attempt.id} failed: ${redact((err as Error).message)}`,
          );
          throw new ServiceUnavailableException(
            'The payment provider could not be reached. Try again.',
          );
        }
        if (!res.cancelled) throw new AttemptStillLive(attempt, res.state);
      }
      const moved = await tx.payment.updateMany({
        where: { id: attempt.id, status: { in: OPEN } },
        data: {
          status: PaymentStatus.FAILED,
          failedAt: new Date(),
          failureReason: reason.slice(0, 200),
          gatewayStatus: 'CANCELLED',
        },
      });
      if (moved.count === 0) continue;
      await this.record(tx, attempt.tenantId, attempt.id, attempt.gateway, 'CANCELLED', {
        amountCents: BigInt(attempt.amountCents),
        currency: attempt.currency,
        providerRef: attempt.gatewayRef ?? undefined,
        status: 'FAILED',
        message: `${reason}${note}`,
        actorId: actor?.sub,
      });
      closed.push(attempt);
    }
    return closed;
  }

  /**
   * Close a booking or an invoice together with every payment attempt still open
   * on it, in the serialised section its attempts are opened and settled under:
   *
   *  1. take `lockKeys` (sorted, so two closers never deadlock);
   *  2. `verify` re-reads the record under the lock and throws if it may no longer
   *     be closed — before anything is cancelled at a provider;
   *  3. every open attempt matched by `attempts` is cancelled at its provider and
   *     marked FAILED;
   *  4. `apply` closes the record.
   *
   * If a provider refuses to cancel an attempt (it is processing, or the payer just
   * paid), nothing is closed: the attempt's reported state is recorded (a capture
   * settles normally, because the record is still open) and a 409 explains why.
   */
  async closeWithOpenAttempts<T>(
    spec: {
      /** What is being closed, for messages: "booking", "invoice". */
      subject: string;
      lockKeys: string[];
      attempts: Prisma.PaymentWhereInput;
      reason: string;
      actor?: PayActor;
    },
    steps: { verify: (tx: Tx) => Promise<void>; apply: (tx: Tx) => Promise<T> },
  ): Promise<T> {
    let outcome: { value: T; closed: Payment[] };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        for (const key of [...new Set(spec.lockKeys)].sort()) await this.lockKey(tx, key);
        await steps.verify(tx);
        const closed = await this.closeOpenAttemptsTx(tx, spec.attempts, spec.reason, spec.actor);
        return { value: await steps.apply(tx), closed };
      }, LOCKED_TX);
    } catch (err) {
      if (!(err instanceof AttemptStillLive)) throw err;
      // Outside the lock: settling takes the same lock.
      if (err.state) {
        await this.applyProviderState(err.payment, err.state, spec.actor).catch((e) =>
          this.logger.warn(
            `Recording the state of payment ${err.payment.id} failed: ${redact((e as Error).message)}`,
          ),
        );
      }
      throw new ConflictException({
        message: `A payment for this ${spec.subject} is being processed or has just been completed, so the ${spec.subject} cannot be cancelled right now. Refresh to see where the payment stands.`,
        details: { paymentId: err.payment.id },
      });
    }
    for (const attempt of outcome.closed) {
      await this.audit.log({
        tenantId: attempt.tenantId,
        actorId: spec.actor?.sub,
        actorEmail: spec.actor?.email ?? undefined,
        action: 'PAYMENT_FAIL',
        namespace: 'finance',
        resource: 'payment',
        resourceId: attempt.id,
        beforeState: { status: attempt.status },
        afterState: { status: PaymentStatus.FAILED },
        metadata: { reason: spec.reason, closedWith: 'record cancellation' },
      });
    }
    return outcome.value;
  }

  private serialize<T extends Record<string, any>>(row: T): T {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === 'gatewayResponse') continue;
      out[k] =
        typeof v === 'bigint' ? Number(v) : Array.isArray(v) ? v.map((x) => this.serialize(x)) : v;
    }
    return out as T;
  }

  private async mustFindPayment(tenantId: string, id: string) {
    requireId(id, 'Payment');
    if (!tenantId) throw new BadRequestException('Missing tenant context');
    const p = await this.prisma.payment.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException('Payment not found');
    return p;
  }

  /** Net money received for one record. */
  private async received(db: Db, where: Prisma.PaymentWhereInput): Promise<bigint> {
    const agg = await db.payment.aggregate({
      where: receivedWhere(where),
      _sum: NET_SUM,
    });
    const v = netCents(agg._sum);
    return v < BigInt(0) ? BigInt(0) : v;
  }

  /** Amount already promised to open (unsettled) intents for the same invoice / booking in the last 24 h. */
  private async reserved(db: Db, where: Prisma.PaymentWhereInput): Promise<bigint> {
    const agg = await db.payment.aggregate({
      where: {
        ...where,
        status: { in: OPEN },
        createdAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
      _sum: { amountCents: true },
    });
    return BigInt(agg._sum.amountCents ?? 0);
  }

  // ── intents (organization staff) ───────────────────────────────────────

  /**
   * Create a payment intent against an invoice or a booking of the caller's
   * organization. The amount is determined by the server: the outstanding
   * balance by default, or a smaller partial amount — never more.
   * `idempotencyKey` is honoured: replaying it returns the original payment.
   * Attempts on one invoice / booking are opened one at a time, so two
   * concurrent requests cannot both reserve the same balance.
   */
  async createIntent(
    tenantId: string,
    dto: {
      amount?: number;
      amountCents?: number;
      currency?: string;
      invoiceId?: string;
      bookingId?: string;
      pilgrimId?: string;
      provider?: string;
      scenario?: string;
      idempotencyKey?: string;
    },
    actor?: PayActor,
  ) {
    if (!tenantId) throw new BadRequestException('Missing tenant context');
    if (!dto.invoiceId && !dto.bookingId) {
      throw new BadRequestException('A payment must reference an invoice or a booking');
    }
    const clientKey = dto.idempotencyKey?.trim() || undefined;
    if (clientKey) {
      const existing = await this.prisma.payment.findUnique({
        where: { idempotencyKey: clientKey },
      });
      if (existing) return this.replayIntent(tenantId, existing, dto);
    }
    const target = dto.invoiceId
      ? { kind: 'invoice' as const, id: requireId(dto.invoiceId, 'Invoice') }
      : { kind: 'booking' as const, id: requireId(dto.bookingId, 'Booking') };
    const provider = this.activeProvider(dto.provider);
    const idempotencyKey = clientKey ?? `intent_${randomUUID()}`;

    const created = await this.prisma.$transaction(async (tx) => {
      // The booking first, then its invoice (R2): an attempt on either reserves the same
      // money, so both kinds are opened one at a time.
      const billed =
        target.kind === 'invoice'
          ? await tx.invoice.findFirst({ where: { id: target.id, tenantId }, select: { bookingId: true } })
          : null;
      if (billed?.bookingId) await lockBookingMoney(tx, billed.bookingId);
      await this.lockKey(tx, `pay:${target.kind}:${target.id}`);
      if (clientKey) {
        const raced = await tx.payment.findUnique({ where: { idempotencyKey: clientKey } });
        if (raced) return { kind: 'replay' as const, payment: raced };
      }

      let outstanding: bigint;
      let currency: string;
      let bookingId = dto.bookingId;
      let pilgrimId = dto.pilgrimId;
      if (target.kind === 'invoice') {
        const inv = await tx.invoice.findFirst({ where: { id: target.id, tenantId } });
        if (!inv) throw new NotFoundException('Invoice not found');
        if (inv.bookingId !== (billed?.bookingId ?? null)) {
          throw new ConflictException('This invoice changed meanwhile. Refresh and try again.');
        }
        if (['DRAFT', 'VOID', 'CANCELLED', 'PAID'].includes(String(inv.status))) {
          throw new BadRequestException(`Invoice is ${inv.status} and cannot take payments`);
        }
        // Cancelling the booking takes this invoice's lock too, so this read is current.
        if (inv.bookingId) {
          const b = await tx.booking.findFirst({
            where: { id: inv.bookingId, tenantId },
            select: { status: true },
          });
          if (b && CLOSED_BOOKING.includes(String(b.status))) {
            throw new BadRequestException(
              `The booking of this invoice is ${b.status} and cannot take payments`,
            );
          }
        }
        outstanding = BigInt(inv.totalCents) - BigInt(inv.paidCents);
        currency = inv.currency;
        bookingId = (await bookingCreditedByInvoice(tx, inv)) ?? undefined;
        pilgrimId = inv.pilgrimId ?? undefined;
      } else {
        const booking = await tx.booking.findFirst({ where: { id: target.id, tenantId } });
        if (!booking) throw new NotFoundException('Booking not found');
        if (['CANCELLED', 'REFUNDED'].includes(String(booking.status))) {
          throw new BadRequestException(`Booking is ${booking.status} and cannot take payments`);
        }
        outstanding = BigInt(booking.totalAmountCents) - BigInt(booking.paidAmountCents);
        currency = booking.currency;
        if (pilgrimId) {
          const p = await tx.pilgrim.findFirst({
            where: { id: requireId(pilgrimId, 'Pilgrim'), tenantId },
            select: { id: true },
          });
          if (!p) throw new NotFoundException('Pilgrim not found');
        }
      }
      const pending = await this.reserved(
        tx,
        target.kind === 'invoice'
          ? {
              tenantId,
              OR: [{ invoiceId: target.id }, ...(bookingId ? [{ bookingId, invoiceId: null }] : [])],
            }
          : { bookingId, tenantId },
      );
      outstanding -= pending;
      if (outstanding <= BigInt(0)) {
        throw new BadRequestException(
          pending > BigInt(0)
            ? 'The outstanding balance is already covered by open payment attempts'
            : 'Nothing is outstanding',
        );
      }
      if (dto.currency && dto.currency.toUpperCase() !== currency.toUpperCase()) {
        throw new BadRequestException(`Currency must be ${currency}`);
      }

      const requested =
        dto.amountCents != null
          ? BigInt(Math.round(Number(dto.amountCents)))
          : dto.amount != null
            ? BigInt(Math.round(Number(dto.amount) * 100))
            : outstanding;
      if (requested <= BigInt(0)) throw new BadRequestException('Amount must be greater than zero');
      if (requested > outstanding) {
        throw new BadRequestException(
          `Amount exceeds the outstanding balance (${Number(outstanding) / 100} ${currency})`,
        );
      }

      const intent = await this.viaProvider('create intent', () =>
        provider.createIntent({
          amountCents: requested,
          currency,
          reference: idempotencyKey,
          scenario: provider.name === 'sandbox' ? dto.scenario : undefined,
          metadata: {
            tenantId,
            invoiceId: dto.invoiceId,
            bookingId,
            description: `Umrah Connect payment ${idempotencyKey}`,
          },
        }),
      );
      const failed = intent.status === 'FAILED';
      const payment = await tx.payment.create({
        data: {
          tenantId,
          invoiceId: dto.invoiceId,
          bookingId,
          pilgrimId,
          amountCents: requested,
          currency,
          gateway: provider.name,
          gatewayRef: intent.providerRef,
          gatewayStatus: intent.status,
          gatewayResponse: intent.raw as Prisma.InputJsonValue,
          idempotencyKey,
          status: failed ? PaymentStatus.FAILED : PaymentStatus.PENDING,
          failedAt: failed ? new Date() : undefined,
          failureReason: failed ? String((intent.raw as any)?.reason ?? 'declined') : undefined,
        },
      });
      await this.record(tx, tenantId, payment.id, provider.name, 'INTENT_CREATED', {
        amountCents: requested,
        currency,
        providerRef: intent.providerRef,
        status: intent.status,
        actorId: actor?.sub,
        payload: intent.raw,
      });
      return { kind: 'created' as const, payment, clientSecret: intent.clientSecret };
    }, LOCKED_TX);

    if (created.kind === 'replay') return this.replayIntent(tenantId, created.payment, dto);
    const { payment, clientSecret } = created;
    await this.audit.log({
      tenantId,
      actorId: actor?.sub,
      actorEmail: actor?.email ?? undefined,
      action: 'PAYMENT_INITIATE',
      namespace: 'finance',
      resource: 'payment',
      resourceId: payment.id,
      afterState: { status: payment.status, gateway: provider.name },
      metadata: {
        amountCents: Number(payment.amountCents),
        currency: payment.currency,
        idempotencyKey,
      },
    });
    return { ...this.serialize(payment), clientSecret, idempotentReplay: false };
  }

  /** A replayed idempotency key returns the original attempt (and lets an open one continue). */
  private async replayIntent(
    tenantId: string,
    existing: Payment,
    dto: { invoiceId?: string; bookingId?: string },
  ) {
    const sameTarget = dto.invoiceId
      ? dto.invoiceId === existing.invoiceId
      : !dto.bookingId || dto.bookingId === existing.bookingId;
    if (existing.tenantId !== tenantId || !sameTarget) {
      throw new ConflictException('Idempotency key already used');
    }
    const { payment, clientSecret } = await this.syncWithProvider(existing);
    return { ...this.serialize(payment), clientSecret, idempotentReplay: true };
  }

  /**
   * Confirm / reconcile an intent. Sandbox captures inline. For Stripe this reads
   * the PaymentIntent server-side and settles only if Stripe says it succeeded.
   */
  async confirmIntent(tenantId: string, id: string, scenario?: string, actor?: PayActor) {
    const payment = await this.mustFindPayment(tenantId, id);
    return this.reconcile(payment, scenario, actor);
  }

  /**
   * Hand the client secret of an open card attempt back to its organization, so
   * a closed tab or a reload continues the same attempt instead of opening a
   * second one for the same balance.
   */
  async resumeIntent(tenantId: string, id: string) {
    const payment = await this.mustFindPayment(tenantId, id);
    this.providerFor(payment.gateway);
    const synced = await this.syncWithProvider(payment, { force: true });
    return { ...this.serialize(synced.payment), clientSecret: synced.clientSecret };
  }

  /**
   * Abandon an open attempt. The provider invalidates it first, so it can never
   * be paid afterwards, and only then is its reservation released.
   */
  async cancelIntent(tenantId: string, id: string, actor?: PayActor) {
    const payment = await this.mustFindPayment(tenantId, id);
    if (!OPEN.includes(payment.status)) {
      throw new BadRequestException(
        `Only an open payment attempt can be cancelled (this one is ${payment.status})`,
      );
    }
    const provider = this.providerFor(payment.gateway);
    const res = await provider.cancel(payment.gatewayRef ?? '').catch((err) => {
      this.logger.warn(`Cancel of payment ${id} failed: ${redact((err as Error).message)}`);
      throw new ServiceUnavailableException(
        'The payment provider could not be reached. Try again.',
      );
    });
    if (!res.cancelled) {
      const current = res.state
        ? await this.applyProviderState(payment, res.state, actor)
        : payment;
      throw new ConflictException({
        message:
          'This payment can no longer be cancelled: the provider is processing or has completed it.',
        details: { paymentId: payment.id, status: current.status },
      });
    }
    return this.serialize(
      await this.markFailed(payment, provider.name, 'cancelled by staff', {}, actor),
    );
  }

  private async reconcile(payment: Payment, scenario?: string, actor?: PayActor) {
    if (payment.status === PaymentStatus.COMPLETED)
      throw new BadRequestException('Payment is already captured');
    if (
      payment.status === PaymentStatus.REFUNDED ||
      payment.status === PaymentStatus.PARTIALLY_REFUNDED
    ) {
      throw new BadRequestException('Payment has been refunded');
    }
    if (payment.status === PaymentStatus.FAILED) {
      throw new BadRequestException('Payment already failed — create a new intent');
    }
    if (payment.status === PaymentStatus.DISPUTED) {
      throw new BadRequestException('Payment is on hold for review and cannot be confirmed');
    }

    const provider = this.providerFor(payment.gateway);
    if (provider.name === 'sandbox') await this.assertStillPayable(payment);
    const res = await provider.confirm(
      payment.gatewayRef ?? '',
      provider.name === 'sandbox' ? scenario : undefined,
    );
    return this.serialize(await this.applyProviderState(payment, res, actor));
  }

  /** Records what the provider reported and returns the payment as it now stands. */
  private async applyProviderState(
    payment: Payment,
    res: CaptureResult,
    actor?: PayActor,
  ): Promise<Payment> {
    if (res.status === 'CAPTURED') {
      const reported = { amountCents: res.amountCents, currency: res.currency };
      return (
        await this.settle(payment.id, payment.gateway, res.providerRef, res.raw, reported, actor)
      ).payment;
    }
    if (res.status === 'FAILED') {
      return this.markFailed(
        payment,
        payment.gateway,
        res.failureReason ?? 'capture_failed',
        res.raw,
        actor,
      );
    }
    // Guarded: never step back from a state a webhook may have written meanwhile.
    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: { in: OPEN } },
      data: {
        status: res.status === 'PROCESSING' ? PaymentStatus.PROCESSING : PaymentStatus.PENDING,
        gatewayStatus: String(res.providerStatus ?? res.status).slice(0, 50),
        // The last declined attempt, while the same intent can still be retried.
        failureReason: res.lastError ? res.lastError.slice(0, 200) : null,
      },
    });
    return this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  }

  /**
   * Bring an open payment up to date with its provider. Read-only at the
   * provider; throttled for GET-driven polling. Returns the client secret only
   * while the intent can still be paid, for the caller to hand to its owner.
   */
  private async syncWithProvider(
    payment: Payment,
    opts: { force?: boolean } = {},
  ): Promise<{ payment: Payment; clientSecret?: string }> {
    if (!OPEN.includes(payment.status)) return { payment };
    const provider = this.providers.get(String(payment.gateway).toLowerCase());
    if (!provider?.retrieve || !provider.isConfigured() || !payment.gatewayRef) return { payment };
    const last = this.lastSync.get(payment.id) ?? 0;
    if (!opts.force && Date.now() - last < SYNC_INTERVAL_MS) return { payment };
    if (this.lastSync.size > 5_000) this.lastSync.clear();
    this.lastSync.set(payment.id, Date.now());
    try {
      const state = await provider.retrieve(payment.gatewayRef);
      const fresh = await this.applyProviderState(payment, state);
      return {
        payment: fresh,
        clientSecret: fresh.status === PaymentStatus.PENDING ? state.clientSecret : undefined,
      };
    } catch (err) {
      this.logger.warn(
        `Provider sync for payment ${payment.id} failed: ${redact((err as Error).message)}`,
      );
      if (opts.force)
        throw new ServiceUnavailableException(
          'The payment provider could not be reached. Try again.',
        );
      return { payment };
    }
  }

  /** Server-side captures must not push an invoice / booking past its total. */
  private async assertStillPayable(payment: Payment) {
    let total: bigint | undefined;
    let paid = BigInt(0);
    if (payment.invoiceId) {
      const inv = await this.prisma.invoice.findUnique({ where: { id: payment.invoiceId } });
      total = inv ? BigInt(inv.totalCents) : undefined;
      paid = await this.received(this.prisma, { invoiceId: payment.invoiceId });
    } else if (payment.listingBookingId) {
      const lb = await this.prisma.listingBooking.findUnique({
        where: { id: payment.listingBookingId },
      });
      total = lb ? BigInt(lb.totalAmountCents) : undefined;
      paid = await this.received(this.prisma, { listingBookingId: payment.listingBookingId });
    } else if (payment.bookingId) {
      const b = await this.prisma.booking.findUnique({ where: { id: payment.bookingId } });
      total = b ? BigInt(b.totalAmountCents) : undefined;
      paid = b ? BigInt(b.paidAmountCents) : BigInt(0);
    }
    if (total !== undefined && paid + BigInt(payment.amountCents) > total) {
      await this.markFailed(
        payment,
        payment.gateway,
        'balance already settled by another payment',
        {},
      );
      throw new ConflictException(
        'This payment would exceed the outstanding balance and was cancelled',
      );
    }
  }

  private async markFailed(
    payment: Payment,
    providerName: string,
    reason: string,
    raw: Record<string, unknown>,
    actor?: PayActor,
  ): Promise<Payment> {
    // Guarded: a capture that landed meanwhile must never be overwritten with a failure.
    const moved = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: { in: OPEN } },
      data: {
        status: PaymentStatus.FAILED,
        failedAt: new Date(),
        failureReason: reason.slice(0, 200),
        gatewayStatus: 'FAILED',
        gatewayResponse: raw as Prisma.InputJsonValue,
      },
    });
    const current = await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    if (moved.count === 0) return current;
    await this.record(this.prisma, payment.tenantId, payment.id, providerName, 'FAILED', {
      amountCents: BigInt(payment.amountCents),
      currency: payment.currency,
      message: reason,
      actorId: actor?.sub,
      payload: raw,
      status: 'FAILED',
    });
    await this.audit.log({
      tenantId: payment.tenantId,
      actorId: actor?.sub,
      actorEmail: actor?.email ?? undefined,
      action: 'PAYMENT_FAIL',
      namespace: 'finance',
      resource: 'payment',
      resourceId: payment.id,
      afterState: { status: current.status },
      metadata: { reason },
    });
    return current;
  }

  /**
   * Mark captured and reconcile everything the payment pays for — in one
   * transaction, exactly once, and only if the provider-reported amount and
   * currency match the record. A mismatch holds the payment as DISPUTED.
   */
  private async settle(
    id: string,
    providerName: string,
    providerRef: string,
    raw: Record<string, unknown>,
    reported: { amountCents?: bigint; currency?: string } = {},
    actor?: PayActor,
  ): Promise<{ payment: Payment; outcome: string }> {
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id } });
    if (payment.status === PaymentStatus.DISPUTED)
      return { payment, outcome: 'ignored: payment is on hold' };
    if (CAPTURE_FINAL.includes(payment.status)) return { payment, outcome: 'already settled' };

    const expected = BigInt(payment.amountCents);
    const mismatch =
      (reported.amountCents !== undefined && reported.amountCents !== expected) ||
      (reported.currency !== undefined &&
        reported.currency.toUpperCase() !== payment.currency.toUpperCase());
    if (mismatch) {
      this.logger.error(
        `Payment ${id}: provider amount/currency does not match the record — not settled`,
      );
      const held = await this.prisma.payment.updateMany({
        where: { id, status: { notIn: CAPTURE_FINAL } },
        data: {
          status: PaymentStatus.DISPUTED,
          gatewayStatus: AMOUNT_MISMATCH,
          gatewayRef: providerRef || payment.gatewayRef,
          capturedCents: reported.amountCents || null,
          capturedCurrency: (reported.currency ?? payment.currency).toUpperCase(),
          failureReason: 'the provider captured a different amount or currency; refund required',
          gatewayResponse: raw as Prisma.InputJsonValue,
        },
      });
      if (held.count > 0) {
        await this.record(this.prisma, payment.tenantId, id, providerName, 'AMOUNT_MISMATCH', {
          amountCents: reported.amountCents ?? BigInt(0),
          currency: reported.currency ?? payment.currency,
          providerRef,
          status: 'HELD',
          message: `expected ${expected} ${payment.currency}`,
          payload: raw,
        });
      }
      const current = await this.prisma.payment.findUniqueOrThrow({ where: { id } });
      return { payment: current, outcome: 'held: amount mismatch' };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // Same section as opening and closing attempts on the record: a cancellation
      // either lands before this capture (and the money is held below) or after it
      // (and sees the booking paid) — never in between.
      const lockKey = this.targetLockKey(payment);
      // The booking first, as every money event on it does (R2); its invoice's key after.
      if (payment.bookingId && !payment.listingBookingId && payment.invoiceId) {
        await lockBookingMoney(tx, payment.bookingId);
      }
      if (lockKey) await this.lockKey(tx, lockKey);
      if (payment.invoiceId) await this.lockInvoiceRow(tx, payment.invoiceId);

      // The record was closed first (the traveler cancelled, the invoice was voided):
      // the money moved at the provider, but it must not revive or pay the record.
      // It is held, uncounted, until Finance refunds it.
      const closed = await this.closedTarget(tx, payment);
      if (closed) {
        const held = await tx.payment.updateMany({
          where: { id, status: { notIn: CAPTURE_FINAL } },
          data: {
            status: PaymentStatus.DISPUTED,
            paidAt: new Date(),
            gatewayStatus: CAPTURED_AFTER_CANCEL,
            gatewayRef: providerRef || payment.gatewayRef,
            gatewayResponse: raw as Prisma.InputJsonValue,
            failedAt: null,
            failureReason: `captured after ${closed}; refund required`,
          },
        });
        if (held.count === 0) return { claimed: false, overpaid: BigInt(0) };
        await this.record(tx, payment.tenantId, id, providerName, 'CAPTURED', {
          amountCents: expected,
          currency: payment.currency,
          providerRef,
          status: 'HELD',
          message: `captured after ${closed}`,
          actorId: actor?.sub,
          payload: raw,
        });
        await this.record(tx, payment.tenantId, id, providerName, 'REFUND_REQUIRED', {
          amountCents: expected,
          currency: payment.currency,
          providerRef,
          status: 'REFUND_REQUIRED',
          message: `${closed} before this payment was captured; the money is not counted and must be refunded`,
        });
        return { claimed: false, overpaid: BigInt(0), heldBecause: closed };
      }

      const claimed = await tx.payment.updateMany({
        where: { id, status: { notIn: CAPTURE_FINAL } },
        data: {
          status: PaymentStatus.COMPLETED,
          paidAt: new Date(),
          gatewayStatus: 'CAPTURED',
          gatewayRef: providerRef || payment.gatewayRef,
          gatewayResponse: raw as Prisma.InputJsonValue,
          failedAt: null,
          failureReason: null,
        },
      });
      if (claimed.count === 0) return { claimed: false, overpaid: BigInt(0) };
      const target = await this.ontoLiveBookingInvoice(tx, payment, providerName, actor);
      const { overpaidCents } = await this.reconcileTargets(tx, target, expected);
      const { id: ledgerRowId } = await this.record(tx, payment.tenantId, id, providerName, 'CAPTURED', {
        amountCents: expected,
        currency: payment.currency,
        providerRef,
        status: 'CAPTURED',
        actorId: actor?.sub,
        payload: raw,
      });
      if (overpaidCents > BigInt(0)) {
        // The money already moved at the provider, so it is recorded — and flagged for a refund.
        await this.record(tx, payment.tenantId, id, providerName, 'OVERPAYMENT', {
          amountCents: overpaidCents,
          currency: payment.currency,
          providerRef,
          status: 'REFUND_REQUIRED',
          message: 'captured more than the outstanding balance; refund the difference',
        });
      }
      return { claimed: true, overpaid: overpaidCents, ledgerRowId };
    }, LOCKED_TX);
    const updated = await this.prisma.payment.findUniqueOrThrow({ where: { id } });
    if ('heldBecause' in result && result.heldBecause) {
      const reason = `captured after ${result.heldBecause}; refund required`;
      this.logger.warn(`Payment ${id} was ${reason}`);
      await this.audit.log({
        tenantId: payment.tenantId,
        actorId: actor?.sub,
        actorEmail: actor?.email ?? undefined,
        action: 'UPDATE',
        namespace: 'finance',
        resource: 'payment',
        resourceId: id,
        beforeState: { status: payment.status },
        afterState: { status: updated.status, gatewayStatus: updated.gatewayStatus },
        metadata: {
          hold: CAPTURED_AFTER_CANCEL,
          reason,
          providerRef,
          amountCents: Number(expected),
        },
      });
      await this.announceRefundRequired(updated, expected, 'It was paid after its record was closed.');
      await this.announceHeldPayment(updated, expected);
      return { payment: updated, outcome: `held: captured after ${result.heldBecause}` };
    }
    if (!('ledgerRowId' in result) || !result.ledgerRowId) return { payment: updated, outcome: 'already settled' };
    if (result.overpaid > BigInt(0)) {
      this.logger.warn(
        `Payment ${id} over-collected ${result.overpaid} ${payment.currency}; refund required`,
      );
      await this.announceRefundRequired(updated, result.overpaid, 'More was paid than was outstanding.');
    }
    await this.audit.log({
      tenantId: payment.tenantId,
      actorId: actor?.sub,
      actorEmail: actor?.email ?? undefined,
      action: 'PAYMENT_COMPLETE',
      namespace: 'finance',
      resource: 'payment',
      resourceId: id,
      afterState: { status: updated.status },
      metadata: { providerRef, overpaidCents: Number(result.overpaid) },
    });
    // The payer is often the one asking, and still wants to hear that the money arrived.
    await this.announceMoney('received', updated, expected, result.ledgerRowId);
    return { payment: updated, outcome: 'captured' };
  }

  /**
   * Money moved through a provider: the organization hears of it, and so does a marketplace
   * customer, who also gets a receipt by email for the ledger row. Never throws.
   */
  private async announceMoney(kind: keyof typeof MONEY_NEWS, payment: Payment, amountCents: bigint, ledgerRowId: string, actorUserId?: string) {
    if (amountCents <= BigInt(0)) return;
    try {
      const amount = formatMoney(payment.capturedCurrency ?? payment.currency, amountCents);
      const news = MONEY_NEWS[kind];
      const about = { actorUserId, type: 'PAYMENT_RECEIVED' };
      // What went wrong with a refund is for the people who can make it again.
      if (kind === 'refund-failed') {
        await this.notifications.notifyTeam(payment.tenantId, 'finance:payment:read', {
          type: 'SYSTEM', title: news.team, body: `${amount} ${news.verb}. Make the refund again.`,
          link: '/finance-payments', data: { paymentId: payment.id }, email: 'refund-failed',
        });
      }
      if (payment.listingBookingId) {
        const booking = await this.prisma.listingBooking.findUnique({
          where: { id: payment.listingBookingId },
          select: { id: true, listingId: true, customerUserId: true, listing: { select: { name: true } } },
        });
        if (!booking) return;
        const data = { listingBookingId: booking.id, paymentId: payment.id };
        if (kind !== 'refund-failed') {
          await this.notifications.notifyTeam(payment.tenantId, 'marketplace:listing:manage', {
            ...about, title: news.team, body: `${amount} ${news.verb} for a booking of "${booking.listing.name}".`, link: `/marketplace/${booking.listingId}`, data,
          });
        }
        if (!booking.customerUserId) return;
        await this.notifications.notifyUser(booking.customerUserId, {
          ...about, title: news.customer, body: `${amount} for "${booking.listing.name}".${news.hint}`, link: '/my-bookings', data,
        });
        await this.receipts.email(booking.customerUserId, ledgerRowId);
      } else if (payment.invoiceId && kind !== 'refund-failed') {
        const invoice = await this.prisma.invoice.findUnique({ where: { id: payment.invoiceId }, select: { invoiceRef: true, createdBy: true } });
        if (!invoice) return;
        await this.notifications.notifyMember(payment.tenantId, invoice.createdBy, 'finance:payment:read', {
          ...about, title: news.team, body: `${amount} ${news.verb} for invoice ${invoice.invoiceRef}.`,
          link: `/finance/invoices/${payment.invoiceId}`, data: { paymentId: payment.id },
        });
      } else if (payment.bookingId && kind !== 'refund-failed') {
        const booking = await this.prisma.booking.findUnique({ where: { id: payment.bookingId }, select: { bookingRef: true, createdBy: true } });
        if (!booking) return;
        await this.notifications.notifyMember(payment.tenantId, booking.createdBy, 'booking:booking:update', {
          ...about, title: news.team, body: `${amount} ${news.verb} for booking ${booking.bookingRef}.`,
          link: `/bookings/${payment.bookingId}`, data: { paymentId: payment.id },
        });
      }
    } catch (error) {
      this.logger.warn(`payment notice for ${payment.id} failed: ${(error as Error).message}`);
    }
  }

  private announceRefundRequired(payment: Payment, amountCents: bigint, why: string) {
    return this.notifications.notifyTeam(payment.tenantId, 'finance:payment:read', {
      type: 'SYSTEM', title: 'A payment must be refunded', email: 'refund-required',
      body: `${formatMoney(payment.currency, amountCents)}. ${why}`, link: '/finance-payments', data: { paymentId: payment.id },
    });
  }

  /** The customer paid a booking that was already cancelled: they should not have to discover it. */
  private async announceHeldPayment(payment: Payment, amountCents: bigint) {
    if (!payment.listingBookingId) return;
    const booking = await this.prisma.listingBooking
      .findUnique({ where: { id: payment.listingBookingId }, select: { customerUserId: true } })
      .catch(() => null);
    await this.notifications.notifyUser(booking?.customerUserId, {
      type: 'PAYMENT_RECEIVED', title: 'Your payment arrived after the booking was cancelled',
      body: `${formatMoney(payment.currency, amountCents)} is on hold and is not used for the booking. The seller was asked to refund it.`,
      link: '/my-bookings', data: { paymentId: payment.id },
    });
  }

  /**
   * B11: a payment opened against an operator booking that is captured after the booking got
   * its customer invoice belongs on that invoice, as if it had been there when the invoice was
   * made; otherwise the invoice would ask for the same money again. Runs inside `settle`, under
   * the booking's lock, which generate-invoice also takes: either the invoice existed before
   * this capture (and the payment moves here) or it is made afterwards (and moves it then).
   */
  private async ontoLiveBookingInvoice(
    tx: Tx,
    payment: Payment,
    providerName: string,
    actor?: PayActor,
  ): Promise<Payment> {
    if (payment.invoiceId || !payment.bookingId || payment.listingBookingId) return payment;
    const inv = await tx.invoice.findFirst({
      where: { ...liveCustomerInvoiceWhere(payment.tenantId, payment.bookingId), currency: currencyIs(payment.currency) },
      select: { id: true },
    });
    if (!inv) return payment;
    await this.lockInvoiceRow(tx, inv.id);
    const moved = await tx.payment.update({ where: { id: payment.id }, data: { invoiceId: inv.id } });
    await this.record(tx, payment.tenantId, payment.id, providerName, 'MOVED_TO_INVOICE', {
      amountCents: BigInt(payment.amountCents),
      currency: payment.currency,
      status: 'MOVED',
      message: 'captured after the booking was invoiced; moved onto its invoice',
      payload: { fromInvoiceId: null, toInvoiceId: inv.id, bookingId: payment.bookingId },
      actorId: actor?.sub,
    });
    return moved;
  }

  /**
   * Recompute what the payment pays for. Invoices and marketplace bookings are
   * summed from their payments; an operator booking's paid amount moves by
   * `bookingDeltaCents` (it also carries the deposit recorded at creation).
   */
  private async reconcileTargets(
    tx: Tx,
    payment: {
      invoiceId: string | null;
      bookingId: string | null;
      listingBookingId: string | null;
    },
    bookingDeltaCents: bigint,
  ): Promise<{ overpaidCents: bigint }> {
    let overpaidCents = BigInt(0);
    if (payment.invoiceId) {
      // Taken before the sum is read, so a concurrent money event is either in it or waits (B10).
      await this.lockInvoiceRow(tx, payment.invoiceId);
      const inv = await tx.invoice.findUnique({ where: { id: payment.invoiceId } });
      if (inv) {
        const paid = await this.received(tx, { invoiceId: inv.id });
        const total = BigInt(inv.totalCents);
        const keepLabel = ['DRAFT', 'SENT', 'OVERDUE', 'VOID', 'CANCELLED'].includes(inv.status);
        const terminal = inv.status === 'VOID' || inv.status === 'CANCELLED';
        const status = terminal
          ? inv.status
          : paid <= BigInt(0)
            ? keepLabel
              ? inv.status
              : 'ISSUED'
            : paid >= total
              ? 'PAID'
              : 'PARTIALLY_PAID';
        await tx.invoice.update({
          where: { id: inv.id },
          data: {
            paidCents: paid,
            status: status as any,
            paidAt: status === 'PAID' ? (inv.paidAt ?? new Date()) : null,
          },
        });
        if (paid > total) overpaidCents = paid - total;
      }
    }
    if (payment.bookingId) await adjustBookingPaid(tx, payment.bookingId, bookingDeltaCents);
    if (payment.listingBookingId) {
      const lb = await tx.listingBooking.findUnique({ where: { id: payment.listingBookingId } });
      if (lb) {
        const paid = await this.received(tx, { listingBookingId: lb.id });
        const total = BigInt(lb.totalAmountCents);
        // Refunds of held money (never counted) do not make the booking "refunded".
        const refunds = await tx.payment.aggregate({
          where: {
            listingBookingId: lb.id,
            OR: [{ gatewayStatus: null }, { gatewayStatus: { notIn: UNCOUNTED_HOLDS } }],
          },
          _sum: { refundedCents: true },
        });
        const anyRefund = BigInt(refunds._sum.refundedCents ?? 0) > BigInt(0);
        const paymentStatus =
          paid <= BigInt(0)
            ? anyRefund
              ? 'REFUNDED'
              : 'UNPAID'
            : paid >= total
              ? 'PAID'
              : 'PARTIAL';
        await tx.listingBooking.update({
          where: { id: lb.id },
          data: {
            paymentStatus,
            ...(paymentStatus === 'PAID' && lb.status === 'PENDING' ? { status: 'CONFIRMED' } : {}),
            ...(paymentStatus === 'REFUNDED' ? { status: 'REFUNDED' } : {}),
          },
        });
        if (!payment.invoiceId && paid > total) overpaidCents = paid - total;
      }
    }
    return { overpaidCents };
  }

  // ── refunds ────────────────────────────────────────────────────────────

  /**
   * Refund a captured gateway payment through its provider. The payment row is
   * locked for the whole operation, so concurrent refunds are serialised. The provider
   * idempotency reference is the payment and its refunded total, without the amount: until
   * that total moves, the provider will not treat a different amount as a new refund. That
   * covers a refund the provider made but this database lost. It also means a refund the
   * provider itself failed can only be retried at the same amount until its key expires.
   */
  /**
   * Refund a captured payment through its provider.
   *
   * R4: the provider is never called inside a database transaction. The refund is first
   * committed as a PENDING attempt (which reserves its amount against the balance), then
   * sent, then recorded under the payment's locks. An attempt whose answer was
   * lost (a timeout, a crash, a failed commit) is settled from the provider's own list of
   * refunds before anything new is sent, so a retry never becomes a second refund.
   *
   * R5: each attempt sends its own reference, `<payment>:a<n>`, where n counts every attempt
   * ever made on the payment. A reference is never sent for two different refunds, even if
   * the refunded total goes down again after a failed refund (B12).
   *
   * B8: the caller must send an Idempotency-Key or the refunded total it saw. The key is kept
   * with the attempt: a failed answer releases it in the request layer, so a retry reaches
   * this method again and must find the refund it already made instead of making another.
   */
  async refund(
    tenantId: string,
    id: string,
    amount?: number,
    reason?: string,
    actor?: PayActor,
    expectedRefundedCents?: number,
    idempotencyKey?: string,
  ) {
    const payment0 = await this.mustFindPayment(tenantId, id);
    const provider = this.providerFor(payment0.gateway);
    assertRefundProtected(idempotencyKey, expectedRefundedCents);
    await this.settleRefundAttempts(provider, payment0);

    const key = idempotencyKey?.trim() || undefined;
    const attempt = await this.inMoneyLocks(id, async (tx, payment) => {
      const earlier = key ? await this.refundAttemptWithKey(tx, id, key, amount, actor) : null;
      if (earlier) return null;
      // Held money is held until exactly this happens.
      if (!SETTLED.includes(payment.status) && !isHeldForRefund(payment))
        throw new BadRequestException('Only a captured payment can be refunded');
      const already = BigInt(payment.refundedCents);
      // Refunds still being sent reserve their amount: they count against the balance and
      // as already refunded for the caller's check, so a repeat made against the total it
      // saw before them is refused rather than sent a second time (B8, R4).
      const open = await tx.paymentTransaction.aggregate({
        where: { paymentId: id, type: 'REFUND_ATTEMPT', status: 'PENDING' },
        _sum: { amountCents: true },
      });
      const reserved = BigInt(open._sum.amountCents ?? 0);
      assertRefundBalanceUnchanged(already + reserved, expectedRefundedCents);
      const currency = payment.capturedCurrency ?? payment.currency;
      const remaining = netCents({ ...payment, amountCents: capturedCents(payment) }) - reserved;
      if (remaining <= BigInt(0))
        throw new BadRequestException('Payment is already fully refunded');
      const requested = amount != null ? BigInt(Math.round(Number(amount) * 100)) : remaining;
      if (requested <= BigInt(0))
        throw new BadRequestException('Refund amount must be greater than zero');
      if (requested > remaining) {
        throw new BadRequestException(
          `Refund exceeds the refundable balance (${Number(remaining) / 100} ${currency})`,
        );
      }
      const made = await tx.paymentTransaction.count({ where: { paymentId: id, type: 'REFUND_ATTEMPT' } });
      const reference = `${payment.id}:a${made + 1}`;
      const row = await tx.paymentTransaction.create({
        data: {
          tenantId,
          paymentId: id,
          provider: provider.name,
          type: 'REFUND_ATTEMPT',
          amountCents: requested,
          currency,
          status: 'PENDING',
          message: reason?.slice(0, 400),
          actorId: actor?.sub,
          payload: { reference, ...(key ? { idempotencyKey: key } : {}) },
        },
      });
      return { id: row.id, reference, requested, already };
    });

    // The same request again: its refund is already recorded.
    if (!attempt) {
      return this.serialize(await this.prisma.payment.findUniqueOrThrow({ where: { id } }));
    }

    let res: RefundResult;
    try {
      res = await provider.refund(payment0.gatewayRef ?? '', attempt.requested, attempt.reference);
    } catch (err) {
      this.logger.error(`Refund failed for payment ${id}: ${redact((err as Error).message)}`);
      // The answer may have been lost on its way back: ask the provider what it holds.
      const found = await this.findProviderRefund(provider, payment0, attempt.reference);
      const status = (err as { statusCode?: unknown })?.statusCode;
      const refused = typeof status === 'number' && [400, 402, 404].includes(status);
      if (found) {
        res = found;
      } else if (found === null && (refused || this.refundFailedAtProvider(err))) {
        // A definite no: the provider refused it, or made it and reports it failed.
        await this.closeRefundAttempt(attempt.id, 'FAILED', 'the provider refused or failed the refund');
        throw new ServiceUnavailableException('The payment provider could not process the refund');
      } else {
        // No answer either way: the attempt stays open and is settled before the next refund.
        throw this.refundOutcomeUnknown();
      }
    }
    const { updated, recorded } = await this.recordRefundAttempt(provider.name, id, attempt.id, res);

    await this.audit.log({
      tenantId,
      actorId: actor?.sub,
      actorEmail: actor?.email ?? undefined,
      action: 'UPDATE',
      namespace: 'finance',
      resource: 'payment',
      resourceId: id,
      beforeState: { refundedCents: Number(attempt.already) },
      afterState: { refundedCents: Number(updated.refundedCents), status: updated.status },
      metadata: { reason, refundedCents: Number(recorded), reference: attempt.reference },
    });
    return this.serialize(updated);
  }

  private refundOutcomeUnknown() {
    return new ServiceUnavailableException({
      code: 'REFUND_OUTCOME_UNKNOWN',
      message:
        'The payment provider did not answer. The refund is checked with the provider before any other refund of this payment; look at the payment again shortly.',
    });
  }

  /**
   * The refund this caller already made on the payment with the same Idempotency-Key, or null
   * when a new one may be made: none was, or the one that was did not go through.
   */
  private async refundAttemptWithKey(tx: Tx, paymentId: string, key: string, amount?: number, actor?: PayActor) {
    const made = await tx.paymentTransaction.findFirst({
      where: {
        paymentId,
        type: 'REFUND_ATTEMPT',
        status: { in: ['PENDING', 'SENT'] },
        actorId: actor?.sub ?? null,
        createdAt: { gt: new Date(Date.now() - IDEMPOTENCY_RETENTION_MS) },
        payload: { path: ['idempotencyKey'], equals: key },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!made) return null;
    if (amount != null && BigInt(Math.round(Number(amount) * 100)) !== BigInt(made.amountCents)) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This Idempotency-Key was already used for a different refund. Use a new key.',
      });
    }
    if (made.status === 'PENDING') throw this.refundOutcomeUnknown();
    // Sent, but the provider failed it later: the money came back, so the retry is a new refund.
    const reversed = await tx.paymentTransaction.count({
      where: { paymentId, type: 'REFUND_FAILED', providerRef: made.providerRef },
    });
    return reversed ? null : made;
  }

  /** A refund the provider created and then reported as failed (Stripe returns it as failed or canceled). */
  private refundFailedAtProvider(err: unknown) {
    return /refund (failed|canceled)/i.test(String((err as Error)?.message ?? ''));
  }

  /**
   * The provider's refund sent with `reference`: the refund when it exists and did not fail,
   * `null` when the provider holds none (or only a failed one), `undefined` when it cannot be asked.
   */
  private async findProviderRefund(
    provider: PaymentProvider,
    payment: Payment,
    reference: string,
  ): Promise<RefundResult | null | undefined> {
    let refunds;
    try {
      refunds = await provider.listRefunds(payment.gatewayRef ?? '');
    } catch (err) {
      this.logger.warn(`Could not list refunds for payment ${payment.id}: ${redact((err as Error).message)}`);
      return undefined;
    }
    const r = refunds.find((x) => x.reference === reference);
    if (!r || r.status === 'failed' || r.status === 'canceled') return null;
    return {
      providerRef: r.providerRef,
      refundedCents: r.amountCents,
      raw: { id: r.providerRef, status: r.status, amount: Number(r.amountCents), reference },
    };
  }

  /**
   * R4: settle the payment's open refund attempts from the provider before a new refund. A
   * refund the provider made is recorded; one it never made is closed once the attempt is
   * older than any request could still be (REFUND_ATTEMPT_GRACE_MS), so an attempt still in
   * flight is left to the request that made it.
   */
  private async settleRefundAttempts(provider: PaymentProvider, payment: Payment) {
    const open = await this.prisma.paymentTransaction.findMany({
      where: { paymentId: payment.id, type: 'REFUND_ATTEMPT', status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
    });
    if (!open.length) return;
    let refunds;
    try {
      refunds = await provider.listRefunds(payment.gatewayRef ?? '');
    } catch (err) {
      this.logger.warn(`Could not list refunds for payment ${payment.id}: ${redact((err as Error).message)}`);
      return;
    }
    for (const a of open) {
      const reference = String((a.payload as Record<string, unknown> | null)?.reference ?? '');
      const r = refunds.find((x) => x.reference === reference);
      if (r && r.status !== 'failed' && r.status !== 'canceled') {
        await this.recordRefundAttempt(provider.name, payment.id, a.id, {
          providerRef: r.providerRef,
          refundedCents: r.amountCents,
          raw: { id: r.providerRef, status: r.status, amount: Number(r.amountCents), reference },
        });
      } else if (r || Date.now() - a.createdAt.getTime() > REFUND_ATTEMPT_GRACE_MS) {
        await this.closeRefundAttempt(
          a.id,
          'FAILED',
          r ? `the provider reports the refund ${r.status}` : 'the provider never made this refund',
        );
      }
    }
  }

  private async closeRefundAttempt(attemptId: string, status: 'FAILED', message: string) {
    await this.prisma.paymentTransaction.updateMany({
      where: { id: attemptId, status: 'PENDING' },
      data: { status, message: message.slice(0, 400) },
    });
  }

  /**
   * Record what the provider refunded for one attempt, under the payment's locks. Exactly one
   * caller moves the attempt out of PENDING (the request that sent it, or a later settlement),
   * and only that one changes money; any other finds it settled and changes nothing.
   */
  private async recordRefundAttempt(providerName: string, id: string, attemptId: string, res: RefundResult) {
    const outcome = await this.inMoneyLocks(id, async (tx, payment) => {
      const taken = await tx.paymentTransaction.updateMany({
        where: { id: attemptId, status: 'PENDING' },
        data: { status: 'SENT', providerRef: res.providerRef },
      });
      if (!taken.count) return { updated: payment, recorded: BigInt(0), ledgerRowId: '' };
      const attempt = await tx.paymentTransaction.findUniqueOrThrow({ where: { id: attemptId } });
      const refunded = res.refundedCents;
      const total = BigInt(payment.refundedCents) + refunded;
      const full = total + BigInt(payment.chargebackCents) >= capturedCents(payment);
      const row = await tx.payment.update({
        where: { id },
        data: {
          refundedCents: total,
          refundedAt: new Date(),
          status: full
            ? PaymentStatus.REFUNDED
            : payment.status === PaymentStatus.DISPUTED
              ? PaymentStatus.DISPUTED
              : PaymentStatus.PARTIALLY_REFUNDED,
        },
      });
      // Held money never counted towards the booking or invoice, so returning it changes neither.
      if (countsTowardsTarget(payment)) await this.reconcileTargets(tx, payment, -refunded);
      const ledger = await this.record(tx, payment.tenantId, id, providerName, 'REFUNDED', {
        amountCents: refunded,
        currency: payment.capturedCurrency ?? payment.currency,
        providerRef: res.providerRef,
        status: row.status,
        message: attempt.message ?? undefined,
        actorId: attempt.actorId ?? undefined,
        payload: res.raw,
      });
      return { updated: row, recorded: refunded, ledgerRowId: ledger.id, actorId: attempt.actorId ?? undefined };
    });
    await this.announceMoney('refunded', outcome.updated, outcome.recorded, outcome.ledgerRowId, outcome.actorId);
    return outcome;
  }

  /** A transaction holding the payment's money locks: booking, invoice, payment (R2, R3, B10). */
  private inMoneyLocks<T>(id: string, body: (tx: Tx, payment: Payment) => Promise<T>) {
    return inPaymentLocks((fn) => this.prisma.$transaction(fn, LOCKED_TX), id, body);
  }

  // ── traveler checkout (marketplace bookings) ───────────────────────────

  /**
   * A traveler pays their own marketplace booking. The payment belongs to the
   * provider's organization; the amount is the booking's outstanding balance,
   * computed by the server from the booking total and recorded payments.
   *
   * Re-entering checkout (a double click, a second tab, a reload) resumes the
   * open attempt instead of creating a second PaymentIntent for the same
   * balance. A new attempt is opened only when none is open; an attempt for a
   * different balance is cancelled at the provider first.
   */
  // R05: the traveler pays a PROVIDER organization — payment rows belong to the provider's tenant.
  @SystemScoped('payments.traveler-checkout')
  async createCheckout(
    payer: PayActor & { sub: string },
    listingBookingId: string,
    retried = false,
  ): Promise<CheckoutView> {
    const lb = await this.prisma.listingBooking.findFirst({
      where: { id: requireId(listingBookingId, 'Booking'), customerUserId: payer.sub },
      include: { listing: { include: { vendor: { select: { tenantId: true, name: true } } } } },
    });
    if (!lb) throw new NotFoundException('Booking not found');
    if (['CANCELLED', 'REFUNDED', 'COMPLETED'].includes(lb.status)) {
      throw new BadRequestException(`Booking is ${lb.status} and cannot be paid`);
    }
    if (lb.paymentStatus === 'PAID') throw new BadRequestException('Booking is already paid');
    const providerTenantId = lb.listing.vendor?.tenantId;
    if (!providerTenantId)
      throw new BadRequestException('This provider cannot accept online payments yet');
    const providerOrg = await this.prisma.tenant.findUnique({
      where: { id: providerTenantId },
      select: { status: true, deletedAt: true },
    });
    if (!providerOrg || providerOrg.deletedAt || providerOrg.status !== 'ACTIVE') {
      throw new BadRequestException('This provider cannot accept online payments right now');
    }
    const provider = this.activeProvider();
    const stripeCustomerId =
      provider === this.stripe
        ? await this.viaProvider('ensure customer', () => this.stripeCustomerFor(payer))
        : undefined;

    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockKey(tx, `checkout:${lb.id}`);
      // Re-read under the lock: a cancellation may have landed since the booking was loaded
      // (cancelling takes this lock too), and a cancelled booking must never get a new attempt.
      const current = await tx.listingBooking.findUnique({
        where: { id: lb.id },
        select: { status: true, paymentStatus: true },
      });
      if (!current || ['CANCELLED', 'REFUNDED', 'COMPLETED'].includes(current.status)) {
        throw new BadRequestException(`Booking is ${current?.status ?? 'gone'} and cannot be paid`);
      }
      if (current.paymentStatus === 'PAID')
        throw new BadRequestException('Booking is already paid');
      // Money the provider took but the booking does not count is returned first: asking for
      // the balance now would charge the traveler twice.
      const held = (
        await tx.payment.findMany({ where: { listingBookingId: lb.id, status: PaymentStatus.DISPUTED } })
      ).find(isHeldForRefund);
      if (held) {
        throw new ConflictException({
          message: 'An earlier payment for this booking is on hold until it is refunded. Do not pay again; contact the provider.',
          details: { paymentId: held.id },
        });
      }
      // Money the provider gave back lowered the price; only money that never arrived is owed.
      const outstanding =
        BigInt(lb.totalAmountCents) -
        (await this.received(tx, { listingBookingId: lb.id })) -
        (await this.returnedToTraveler(tx, lb.id));
      if (outstanding <= BigInt(0)) throw new BadRequestException('Nothing is outstanding');

      const open = await tx.payment.findFirst({
        where: { listingBookingId: lb.id, status: { in: OPEN } },
        orderBy: { createdAt: 'desc' },
      });
      if (open) {
        if (open.gateway === provider.name && BigInt(open.amountCents) === outstanding) {
          return { kind: 'resume' as const, payment: open };
        }
        // The balance or the gateway changed: invalidate the old attempt at the provider first.
        const cancelled = await this.providers
          .get(open.gateway)
          ?.cancel(open.gatewayRef ?? '')
          .catch(() => {
            throw new ServiceUnavailableException(
              'The payment provider could not be reached. Try again.',
            );
          });
        if (cancelled && !cancelled.cancelled) {
          throw new ConflictException({
            message: 'A previous payment for this booking is still being processed',
            details: { paymentId: open.id },
          });
        }
        await tx.payment.update({
          where: { id: open.id },
          data: {
            status: PaymentStatus.FAILED,
            failedAt: new Date(),
            failureReason: 'superseded by a new checkout',
          },
        });
      }

      const key = `checkout_${lb.id}_${randomUUID()}`;
      const intent = await this.viaProvider('create intent', () =>
        provider.createIntent({
          amountCents: outstanding,
          currency: lb.currency,
          reference: key,
          metadata: {
            listingBookingId: lb.id,
            providerTenantId,
            payerUserId: payer.sub,
            stripeCustomerId,
            description: `${lb.listing.name} — ${lb.listing.vendor?.name ?? 'Umrah Connect'}`,
          },
        }),
      );
      const failed = intent.status === 'FAILED';
      const payment = await tx.payment.create({
        data: {
          tenantId: providerTenantId,
          listingBookingId: lb.id,
          payerUserId: payer.sub,
          amountCents: outstanding,
          currency: lb.currency,
          gateway: provider.name,
          gatewayRef: intent.providerRef,
          gatewayStatus: intent.status,
          gatewayResponse: intent.raw as Prisma.InputJsonValue,
          idempotencyKey: key,
          status: failed ? PaymentStatus.FAILED : PaymentStatus.PENDING,
          failedAt: failed ? new Date() : undefined,
        },
      });
      await this.record(tx, providerTenantId, payment.id, provider.name, 'INTENT_CREATED', {
        amountCents: outstanding,
        currency: lb.currency,
        providerRef: intent.providerRef,
        status: intent.status,
        actorId: payer.sub,
        payload: intent.raw,
      });
      return { kind: 'created' as const, payment, clientSecret: intent.clientSecret };
    }, LOCKED_TX);

    if (outcome.kind === 'resume') {
      const synced = await this.syncWithProvider(outcome.payment, { force: true });
      // The provider cancelled the open attempt meanwhile: open a fresh one, once.
      if (synced.payment.status === PaymentStatus.FAILED && !retried) {
        return this.createCheckout(payer, listingBookingId, true);
      }
      return this.checkoutView(synced.payment, {
        clientSecret: synced.clientSecret,
        resumed: true,
      });
    }
    const { payment: created, clientSecret } = outcome;
    await this.audit.log({
      tenantId: providerTenantId,
      actorId: payer.sub,
      actorEmail: payer.email ?? undefined,
      action: 'PAYMENT_INITIATE',
      namespace: 'marketplace',
      resource: 'listing_booking_payment',
      resourceId: created.id,
      metadata: {
        listingBookingId: lb.id,
        amountCents: Number(created.amountCents),
        currency: lb.currency,
      },
    });
    return this.checkoutView(created, { clientSecret, resumed: false });
  }

  /** Refunds of money that had counted towards a marketplace booking; refunds of held money are not. */
  private async returnedToTraveler(tx: Prisma.TransactionClient, listingBookingId: string): Promise<bigint> {
    const refunded = await tx.payment.findMany({
      where: { listingBookingId, refundedCents: { gt: 0 } },
      select: { refundedCents: true, gatewayStatus: true },
    });
    return refunded
      .filter((p) => !UNCOUNTED_HOLDS.includes(p.gatewayStatus ?? ''))
      .reduce((sum, p) => sum + BigInt(p.refundedCents), BigInt(0));
  }

  /**
   * What was really paid for each marketplace booking, so a screen can say more than "part paid":
   * received, refunded, and held until refunded. The caller has already
   * established that the bookings are the traveler's own or its organization's.
   */
  @SystemScoped('payments.traveler-checkout')
  async listingBookingMoney(ids: string[]): Promise<Map<string, ListingBookingMoney>> {
    const out = new Map<string, ListingBookingMoney>();
    if (!ids.length) return out;
    const payments = await this.prisma.payment.findMany({
      where: { listingBookingId: { in: ids }, status: { in: [...SETTLED, PaymentStatus.REFUNDED, PaymentStatus.DISPUTED] } },
    });
    for (const id of ids) out.set(id, bookingMoney(payments.filter((p) => p.listingBookingId === id)));
    return out;
  }

  /** Everything a payer's browser may see about its checkout. Never card data. */
  private checkoutView(
    payment: Payment,
    extra: {
      clientSecret?: string;
      resumed?: boolean;
      booking?: { status: string; paymentStatus: string } | null;
    } = {},
  ): CheckoutView {
    return {
      paymentId: payment.id,
      listingBookingId: payment.listingBookingId,
      status: payment.status,
      amountCents: Number(payment.amountCents),
      currency: payment.currency,
      provider: payment.gateway,
      providerStatus: payment.gatewayStatus,
      failureReason: payment.failureReason,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
      resumed: extra.resumed ?? false,
      clientSecret: extra.clientSecret,
      publishableKey: payment.gateway === 'stripe' ? (this.stripe.publishableKey ?? null) : null,
      ...(extra.booking
        ? { bookingStatus: extra.booking.status, bookingPaymentStatus: extra.booking.paymentStatus }
        : {}),
    };
  }

  /**
   * B29: after an account is deleted, strip the person's details from every provider
   * customer we made for them. Call it after the deletion has committed. It never throws:
   * each outcome is logged and counted. The customer and our `payment_customers` row stay,
   * so past invoices and refunds still reconcile.
   *
   * It reads `payment_customers` in the caller's database scope (no system scope of its
   * own): the deleted user's own request, or a system-scoped caller. Any other scope cannot
   * see the rows, so it skips with a warning instead of reporting nothing to redact.
   */
  async redactCustomerRecords(
    userId: string,
  ): Promise<{ redacted: number; failed: number; skipped: number; scopeDenied?: true }> {
    const ctx = currentDbContext();
    if (ctx?.scope !== 'system' && ctx?.userId !== userId) {
      this.logger.warn(
        `Customer redaction for user ${userId} skipped: the caller's scope cannot read their payment customers`,
      );
      return { redacted: 0, failed: 0, skipped: 0, scopeDenied: true };
    }
    const out = { redacted: 0, failed: 0, skipped: 0 };
    let customers: RedactableCustomer[];
    try {
      customers = await this.prisma.paymentCustomer.findMany({
        where: { userId },
        select: { id: true, provider: true, providerCustomerId: true, livemode: true },
      });
    } catch (err) {
      this.logger.error(
        `Customer redaction for user ${userId} could not read payment customers: ${redact((err as Error).message)}`,
      );
      return { ...out, failed: 1 };
    }
    for (const c of customers) out[await this.redactOne(c)]++;
    return out;
  }

  /** One customer at the provider. A success is recorded; anything else stays due for retry. */
  private async redactOne(c: RedactableCustomer): Promise<'redacted' | 'failed' | 'skipped'> {
    const provider = this.providers.get(c.provider.toLowerCase());
    // A Stripe customer lives in one mode; the configured key cannot reach the other.
    const reachable =
      provider?.isConfigured() &&
      (provider !== this.stripe || c.livemode === !this.stripe.testMode);
    if (!provider || !reachable) {
      this.logger.warn(
        `Customer redaction skipped: ${c.provider} customer ${c.providerCustomerId} (livemode ${c.livemode}) is not reachable with the current configuration`,
      );
      return 'skipped';
    }
    try {
      await provider.redactCustomer(c.providerCustomerId);
    } catch (err) {
      this.logger.error(
        `Customer redaction failed for ${c.provider} customer ${c.providerCustomerId}: ${redact((err as Error).message)}`,
      );
      return 'failed';
    }
    this.logger.log(`Redacted ${c.provider} customer ${c.providerCustomerId}`);
    try {
      await this.prisma.paymentCustomer.update({ where: { id: c.id }, data: { redactedAt: new Date() } });
    } catch (err) {
      // Done at the provider; the retry repeats it, which is harmless.
      this.logger.warn(`Recording the redaction of customer ${c.providerCustomerId} failed: ${redact((err as Error).message)}`);
    }
    return 'redacted';
  }

  /**
   * Finish the redactions that deleting an account could not: the provider was down, its key
   * was missing, or the process stopped between closing the account and calling it. Every
   * customer of a deleted user without `redacted_at` is due. Claiming one moves its next
   * attempt on (15 minutes, doubling to a day), so instances never work on the same one and a
   * lasting failure is retried daily rather than dropped.
   */
  @SystemScoped('jobs.maintenance')
  async retryCustomerRedactions(limit = 50) {
    const due = await this.prisma.$queryRaw<RedactableCustomer[]>`
      UPDATE plugin_finance.payment_customers c
         SET redaction_attempts = c.redaction_attempts + 1,
             redaction_next_at = now() + LEAST(interval '15 minutes' * power(2, LEAST(c.redaction_attempts, 7)), interval '1 day')
       WHERE c.id IN (
         SELECT d.id FROM plugin_finance.payment_customers d
           JOIN core.users u ON u.id = d.user_id
          WHERE d.redacted_at IS NULL
            AND u.deleted_at < now() - interval '2 minutes'
            AND (d.redaction_next_at IS NULL OR d.redaction_next_at <= now())
          ORDER BY u.deleted_at
          LIMIT ${limit}
          FOR UPDATE OF d SKIP LOCKED)
      RETURNING c.id, c.provider, c.provider_customer_id AS "providerCustomerId", c.livemode`;
    const out = { redacted: 0, failed: 0, skipped: 0 };
    for (const c of due) out[await this.redactOne(c)]++;
    return out;
  }

  private async stripeCustomerFor(payer: PayActor & { sub: string }): Promise<string> {
    const livemode = !this.stripe.testMode;
    const existing = await this.prisma.paymentCustomer.findUnique({
      where: { userId_provider_livemode: { userId: payer.sub, provider: 'stripe', livemode } },
    });
    if (existing) return existing.providerCustomerId;
    const user = await this.prisma.user.findUnique({
      where: { id: payer.sub },
      select: { email: true, firstName: true, lastName: true },
    });
    const id = await this.stripe.ensureCustomer({
      email: user?.email,
      name: [user?.firstName, user?.lastName].filter(Boolean).join(' ') || undefined,
      reference: `user_${payer.sub}_${livemode ? 'live' : 'test'}`,
    });
    await this.prisma.paymentCustomer.upsert({
      where: { userId_provider_livemode: { userId: payer.sub, provider: 'stripe', livemode } },
      create: { userId: payer.sub, provider: 'stripe', providerCustomerId: id, livemode },
      update: {},
    });
    return id;
  }

  /** The traveler's view of their own checkout; reconciles with the provider server-side. */
  // R05: the payment belongs to the provider's tenant; pinned to payerUserId below.
  @SystemScoped('payments.traveler-checkout')
  async checkoutStatus(payer: { sub: string }, paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: requireId(paymentId, 'Payment'), payerUserId: payer.sub },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    const { payment: fresh } = await this.syncWithProvider(payment);
    const booking = fresh.listingBookingId
      ? await this.prisma.listingBooking.findUnique({
          where: { id: fresh.listingBookingId },
          select: { status: true, paymentStatus: true },
        })
      : null;
    return this.checkoutView(fresh, { booking });
  }

  /** Sandbox only (never in production): completes a traveler checkout the way Stripe.js would. */
  // R05: settles the provider's records for the traveler's own payment (payerUserId below).
  @SystemScoped('payments.traveler-checkout')
  async completeSandboxCheckout(payer: { sub: string }, paymentId: string, scenario?: string) {
    if (this.isProduction) throw new NotFoundException('Not found');
    const payment = await this.prisma.payment.findFirst({
      where: { id: requireId(paymentId, 'Payment'), payerUserId: payer.sub },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.gateway !== 'sandbox')
      throw new BadRequestException('Only sandbox checkouts can be completed here');
    await this.reconcile(payment, scenario, { sub: payer.sub });
    return this.checkoutStatus(payer, paymentId);
  }

  // ── webhooks ───────────────────────────────────────────────────────────

  /**
   * Atomically claim one verified provider event.
   *
   * A unique row is the durable deduplication record, but its mere existence is
   * not proof of completion. Only `processedAt` permits a 200 duplicate
   * acknowledgement. An unprocessed row has a bounded lease: a concurrent
   * delivery gets a retryable 503, while a row abandoned by a crashed worker is
   * reclaimed after the lease expires.
   */
  private async claimWebhookEvent(
    provider: PaymentProvider,
    verified: WebhookVerification,
    payment: Payment | null,
    signature?: string,
  ): Promise<
    | { duplicate: true; event: PaymentWebhookEvent }
    | { duplicate: false; event: PaymentWebhookEvent; token: string }
  > {
    const token = randomUUID();
    const now = new Date();
    const processingExpiresAt = new Date(now.getTime() + WEBHOOK_PROCESSING_LEASE_MS);
    const eventKey = {
      provider_eventId: { provider: provider.name, eventId: verified.eventId },
    };

    try {
      const event = await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: provider.name,
          eventId: verified.eventId,
          type: verified.type.slice(0, 80),
          paymentId: payment?.id,
          tenantId: payment?.tenantId,
          signature: signature?.slice(0, 400),
          payload: verified.raw as Prisma.InputJsonValue,
          processingToken: token,
          processingExpiresAt,
          attemptCount: 1,
        },
      });
      return { duplicate: false, event, token };
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
        throw err;
      }
    }

    // One atomic conditional write decides whether this delivery takes over an
    // abandoned event. Two retries cannot both satisfy this predicate.
    const claimed = await this.prisma.paymentWebhookEvent.updateMany({
      where: {
        provider: provider.name,
        eventId: verified.eventId,
        processedAt: null,
        OR: [{ processingExpiresAt: null }, { processingExpiresAt: { lte: now } }],
      },
      data: {
        processingToken: token,
        processingExpiresAt,
        attemptCount: { increment: 1 },
        paymentId: payment?.id,
        tenantId: payment?.tenantId,
        signature: signature?.slice(0, 400),
        payload: verified.raw as Prisma.InputJsonValue,
      },
    });
    if (claimed.count === 1) {
      const event = await this.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: eventKey });
      return { duplicate: false, event, token };
    }

    const event = await this.prisma.paymentWebhookEvent.findUnique({ where: eventKey });
    if (event?.processedAt) return { duplicate: true, event };

    // Never acknowledge an in-flight/unprocessed event. A non-2xx response is
    // what makes Stripe retain and retry the delivery after the current lease.
    throw new ServiceUnavailableException('Webhook event is already being processed; retry later');
  }

  /**
   * Verify the signature, then process at most once. A replayed delivery is
   * recognised by (provider, eventId) and acknowledged without re-applying. A
   * delivery that fails while processing is forgotten and answered with an
   * error, so the provider's retry is processed instead of being taken for a
   * duplicate; an event left unprocessed by a crash is taken over by a later retry.
   */
  // R05: a signed provider event, not a principal, drives the change (signature checked first below).
  @SystemScoped('payments.webhook')
  async handleWebhook(providerName: string, rawBody: string, signature?: string) {
    const provider = this.providers.get(String(providerName).toLowerCase());
    if (!provider || !provider.isConfigured())
      throw new NotFoundException('Unknown webhook endpoint');
    const verified = provider.verifyWebhook(rawBody, signature);
    if (!verified.valid) {
      this.logger.warn(
        `Webhook rejected for ${provider.name}: ${verified.reason ?? 'invalid signature'}`,
      );
      throw new BadRequestException('Webhook signature verification failed');
    }

    const payment = verified.providerRef
      ? await this.prisma.payment.findFirst({
          where: { gateway: provider.name, gatewayRef: verified.providerRef },
        })
      : null;
    const claim = await this.claimWebhookEvent(provider, verified, payment, signature);
    if (claim.duplicate) {
      return {
        received: true,
        duplicate: true,
        eventId: verified.eventId,
        result: claim.event.result ?? null,
      };
    }

    let result: string;
    try {
      result = payment
        ? await this.applyWebhook(provider.name, payment, verified)
        : 'no matching payment';
    } catch (err) {
      this.logger.error(`Webhook ${verified.eventId} failed: ${redact((err as Error).message)}`);
      // Release only this worker's lease. The durable row remains for audit and
      // the next signed provider retry can claim it immediately.
      await this.prisma.paymentWebhookEvent
        .updateMany({
          where: { id: claim.event.id, processedAt: null, processingToken: claim.token },
          data: { processingToken: null, processingExpiresAt: null },
        })
        .catch(() => undefined);
      throw new ServiceUnavailableException('The webhook could not be processed; retry later');
    }
    const completed = await this.prisma.paymentWebhookEvent.updateMany({
      where: { id: claim.event.id, processedAt: null, processingToken: claim.token },
      data: {
        processedAt: new Date(),
        result: result.slice(0, 200),
        processingToken: null,
        processingExpiresAt: null,
      },
    });
    if (completed.count !== 1) {
      throw new ServiceUnavailableException('Webhook processing lease was lost; retry later');
    }
    return { received: true, duplicate: false, eventId: verified.eventId, result };
  }

  /**
   * Apply one verified event. Stripe does not guarantee delivery order
   * (docs.stripe.com/webhooks, "Event ordering"), so every branch reads the
   * current record and only moves it forward: a late failure never undoes a
   * capture, a late capture never lifts a hold, and a refund that arrives before
   * its capture first records the capture the refunded charge proves.
   */
  private async applyWebhook(
    providerName: string,
    payment: Payment,
    ev: WebhookVerification,
  ): Promise<string> {
    if (
      providerName === 'stripe' &&
      ev.livemode !== undefined &&
      ev.livemode === this.stripe.testMode
    ) {
      this.logger.warn(
        `Ignoring Stripe event ${ev.eventId}: livemode=${ev.livemode} does not match the configured key`,
      );
      return 'ignored: livemode mismatch';
    }
    if (ev.reference && ev.reference !== payment.idempotencyKey) {
      this.logger.warn(
        `Ignoring event ${ev.eventId}: its reference does not match payment ${payment.id}`,
      );
      return 'ignored: reference mismatch';
    }
    await this.record(this.prisma, payment.tenantId, payment.id, providerName, 'WEBHOOK_RECEIVED', {
      providerRef: ev.providerRef,
      status: ev.type,
      message: `webhook ${ev.type}`,
      payload: ev.raw,
    });
    switch (ev.type) {
      case 'payment.captured':
      case 'payment.succeeded': {
        const reported = { amountCents: ev.amountCents, currency: ev.currency };
        return (await this.settle(payment.id, providerName, ev.providerRef ?? '', ev.raw, reported))
          .outcome;
      }
      case 'payment.processing': {
        const moved = await this.prisma.payment.updateMany({
          where: { id: payment.id, status: { in: OPEN } },
          data: { status: PaymentStatus.PROCESSING, gatewayStatus: 'processing' },
        });
        return moved.count ? 'processing' : `ignored: already ${payment.status}`;
      }
      case 'payment.attempt_failed': {
        // The intent stays payable; only a cancellation fails it for good.
        const reason = (ev.failureReason ?? 'payment_failed').slice(0, 200);
        const moved = await this.prisma.payment.updateMany({
          where: { id: payment.id, status: { in: OPEN } },
          data: {
            status: PaymentStatus.PENDING,
            gatewayStatus: 'requires_payment_method',
            failureReason: reason,
          },
        });
        if (moved.count) return `attempt declined: ${reason}`;
        return payment.status === PaymentStatus.FAILED
          ? 'ignored: already failed'
          : 'ignored: already captured';
      }
      case 'payment.failed': {
        if (payment.status === PaymentStatus.FAILED) return 'ignored: already failed';
        if (!OPEN.includes(payment.status)) return 'ignored: already captured';
        const reason = ev.failureReason ?? 'gateway reported failure';
        const failed = await this.markFailed(payment, providerName, reason, ev.raw);
        return failed.status === PaymentStatus.FAILED ? 'failed' : 'ignored: already captured';
      }
      case 'payment.refunded':
        return this.syncRefundFromWebhook(providerName, payment, ev);
      case 'payment.refund_failed':
        return this.reverseFailedRefund(providerName, payment, ev);
      case 'payment.disputed':
        return this.openDispute(providerName, payment, ev);
      case 'payment.dispute_closed':
        return this.closeDispute(providerName, payment, ev);
      default:
        return 'ignored';
    }
  }

  private async syncRefundFromWebhook(
    providerName: string,
    payment: Payment,
    ev: WebhookVerification,
  ) {
    if (ev.amountCents === undefined) return 'ignored: no amount';
    // A refunded charge proves its capture. Record the capture first when its own
    // event has not arrived yet — with the usual amount / currency check.
    if (OPEN.includes(payment.status) || payment.status === PaymentStatus.FAILED) {
      if (ev.capturedCents === undefined)
        return 'ignored: authorisation released, nothing was captured';
      const reported = { amountCents: ev.capturedCents, currency: ev.currency };
      await this.settle(payment.id, providerName, ev.providerRef ?? '', ev.raw, reported);
    }
    const cumulative = ev.amountCents;
    // A refund attempt whose answer was lost is settled from the provider first (R4).
    const provider = this.providers.get(providerName);
    if (provider) await this.settleRefundAttempts(provider, payment);
    const outcome = await this.inMoneyLocks(payment.id, async (tx, p) => {
      if (cumulative > capturedCents(p)) {
        this.logger.warn(`Refund event ${ev.eventId} exceeds payment ${p.id}`);
        return 'ignored: refund exceeds amount';
      }
      // B12: the provider's total from before a refund failed still counts the failed refund.
      const created = Number((ev.raw as Record<string, unknown>)?.created);
      if (Number.isFinite(created)) {
        const failures = await tx.paymentTransaction.findMany({
          where: { paymentId: p.id, type: 'REFUND_FAILED' },
          select: { payload: true },
        });
        const lastFailure = Math.max(
          ...failures.map((f) => Number((f.payload as Record<string, unknown> | null)?.eventCreated ?? NaN)).filter(Number.isFinite),
        );
        if (created <= lastFailure) return 'ignored: older than a recorded refund failure';
      }
      // An attempt still in flight records its own refund (R4): count it as known.
      const inFlight = await tx.paymentTransaction.aggregate({
        where: { paymentId: p.id, type: 'REFUND_ATTEMPT', status: 'PENDING' },
        _sum: { amountCents: true },
      });
      const known = BigInt(p.refundedCents) + BigInt(inFlight._sum.amountCents ?? 0);
      if (cumulative <= known) {
        return cumulative <= BigInt(p.refundedCents)
          ? 'ignored: already reflected'
          : 'ignored: a refund attempt in flight records it';
      }
      const delta = cumulative - known;
      const newTotal = BigInt(p.refundedCents) + delta;
      if (p.status === PaymentStatus.DISPUTED) {
        // Money returned on a held payment: keep the hold, record what the provider reports.
        // Money held until it is refunded is resolved by its full refund.
        const resolved = isHeldForRefund(p) && newTotal >= capturedCents(p);
        const row = await tx.payment.update({
          where: { id: p.id },
          data: {
            refundedCents: newTotal,
            refundedAt: new Date(),
            ...(resolved ? { status: PaymentStatus.REFUNDED } : {}),
          },
        });
        // Under an open dispute the money still counts, so what was returned comes off now;
        // losing the dispute later takes off only the rest.
        if (countsTowardsTarget(p)) await this.reconcileTargets(tx, p, -delta);
        const ledger = await this.record(tx, p.tenantId, p.id, providerName, 'REFUND_SYNCED', {
          amountCents: delta,
          currency: p.capturedCurrency ?? p.currency,
          status: resolved ? PaymentStatus.REFUNDED : p.status,
          message: resolved
            ? 'the held payment was refunded in full'
            : 'refund recorded on a held payment',
        });
        return { row, delta, ledgerRowId: ledger.id, result: resolved ? 'held payment refunded' : 'refund recorded on held payment' };
      }
      if (!SETTLED.includes(p.status)) return 'deferred: capture not recorded';
      const row = await tx.payment.update({
        where: { id: p.id },
        data: {
          refundedCents: newTotal,
          refundedAt: new Date(),
          status:
            newTotal + BigInt(p.chargebackCents) >= BigInt(p.amountCents)
              ? PaymentStatus.REFUNDED
              : PaymentStatus.PARTIALLY_REFUNDED,
        },
      });
      await this.reconcileTargets(tx, p, -delta);
      const ledger = await this.record(tx, p.tenantId, p.id, providerName, 'REFUND_SYNCED', {
        amountCents: delta,
        currency: p.currency,
        providerRef: ev.providerRef,
        status: row.status,
        message: 'refund reported by the provider',
      });
      return { row, delta, ledgerRowId: ledger.id, result: 'refund synced' };
    });
    if (typeof outcome === 'string') return outcome;
    await this.announceMoney('refunded', outcome.row, outcome.delta, outcome.ledgerRowId);
    return outcome.result;
  }

  private async openDispute(providerName: string, payment: Payment, ev: WebhookVerification) {
    // Under the money locks: an invoice being made for the booking either sees the dispute and
    // is refused, or has already taken the payment.
    const before = await this.inMoneyLocks(payment.id, async (tx, p) => {
      const open = p.status === PaymentStatus.DISPUTED && p.gatewayStatus === 'DISPUTE_OPEN';
      if (p.status === PaymentStatus.DISPUTED && !(open && ev.disputeRef)) return 'ignored: already on hold';
      // Events can arrive twice or out of order: a dispute already opened or closed here is not opened again.
      if (ev.disputeRef) {
        const seen = await this.disputes(tx, p.id);
        if (seen.opened.has(ev.disputeRef)) return 'ignored: already on hold';
        if (seen.closed.has(ev.disputeRef)) return 'ignored: dispute already closed';
      }
      await tx.payment.update({
        where: { id: p.id },
        data: { status: PaymentStatus.DISPUTED, gatewayStatus: 'DISPUTE_OPEN' },
      });
      await this.record(tx, p.tenantId, p.id, providerName, 'DISPUTE_OPENED', {
        amountCents: ev.amountCents ?? BigInt(p.amountCents),
        currency: p.currency,
        providerRef: ev.providerRef,
        status: 'DISPUTED',
        message: 'the payer opened a dispute; the payment is on hold',
        payload: ev.disputeRef ? { disputeRef: ev.disputeRef } : undefined,
      });
      return p;
    });
    if (typeof before === 'string') return before;
    await this.audit.log({
      tenantId: payment.tenantId,
      action: 'UPDATE',
      namespace: 'finance',
      resource: 'payment',
      resourceId: payment.id,
      beforeState: { status: before.status },
      afterState: { status: PaymentStatus.DISPUTED },
      metadata: { eventId: ev.eventId },
    });
    await this.notifications.notifyTeam(payment.tenantId, 'finance:payment:read', {
      type: 'SYSTEM', title: 'A payer disputed a payment', email: 'dispute-opened',
      body: `${formatMoney(payment.currency, ev.amountCents ?? payment.amountCents)} is on hold. Answer the dispute at the payment provider before its deadline.`,
      link: '/finance-payments', data: { paymentId: payment.id },
    });
    return before.paidAt ? 'disputed' : 'disputed (capture not recorded)';
  }

  /** The provider's ids of the disputes the ledger holds as opened and as closed. */
  private async disputes(tx: Tx, paymentId: string) {
    const rows = await tx.paymentTransaction.findMany({
      where: { paymentId, type: { startsWith: 'DISPUTE_' } },
      select: { type: true, payload: true },
    });
    const opened = new Set<string>();
    const closed = new Set<string>();
    for (const r of rows) {
      const ref = (r.payload as Record<string, unknown> | null)?.disputeRef;
      if (typeof ref === 'string') (r.type === 'DISPUTE_OPENED' ? opened : closed).add(ref);
    }
    return { opened, closed };
  }

  /**
   * Only `lost` takes money, and only the part that was disputed. `warning_closed` (an inquiry
   * that never became a chargeback) and `prevented` leave it with the merchant, as `won`
   * returns it. The hold ends when the payment's last open dispute closes.
   */
  private async closeDispute(providerName: string, payment: Payment, ev: WebhookVerification) {
    const lost = ev.disputeStatus === 'lost';
    if (!lost && !['won', 'warning_closed', 'prevented'].includes(ev.disputeStatus ?? '')) {
      this.logger.warn(`Dispute event ${ev.eventId} closed with unknown status "${ev.disputeStatus}"; payment ${payment.id} is left as it is`);
      return 'ignored: unknown dispute outcome';
    }
    const outcome = lost ? 'DISPUTE_LOST' : ev.disputeStatus === 'won' ? 'DISPUTE_WON' : 'DISPUTE_CLOSED';
    const result = await this.inMoneyLocks(payment.id, async (tx, p) => {
      const onHold = p.status === PaymentStatus.DISPUTED && p.gatewayStatus === 'DISPUTE_OPEN';
      // The closing event can overtake the opening one: a captured payment is settled from it.
      if (!onHold && !(ev.disputeRef && SETTLED.includes(p.status))) return 'ignored';
      const seen = await this.disputes(tx, p.id);
      if (ev.disputeRef && seen.closed.has(ev.disputeRef)) return 'ignored: dispute already closed';
      const amount = BigInt(p.amountCents);
      const refunded = BigInt(p.refundedCents);
      const remaining = amount - refunded - BigInt(p.chargebackCents);
      // An amount in another currency cannot be compared, so the whole rest is taken off.
      const disputed =
        ev.amountCents != null && (!ev.currency || sameCurrency(ev.currency, p.currency)) ? ev.amountCents : remaining;
      const taken = lost && p.paidAt ? (disputed < remaining ? disputed : remaining) : BigInt(0);
      const chargeback = BigInt(p.chargebackCents) + taken;
      const stillOpen = [...seen.opened].some((ref) => ref !== ev.disputeRef && !seen.closed.has(ref));

      let status: PaymentStatus = PaymentStatus.COMPLETED;
      let gatewayStatus = outcome;
      if (stillOpen && ev.disputeRef) {
        status = PaymentStatus.DISPUTED;
        gatewayStatus = 'DISPUTE_OPEN';
      } else if (!p.paidAt) {
        status = PaymentStatus.DISPUTED;
      } else if (chargeback >= amount) {
        status = PaymentStatus.DISPUTED;
        gatewayStatus = 'DISPUTE_LOST';
      } else if (refunded + chargeback >= amount) {
        status = PaymentStatus.REFUNDED;
      } else if (refunded > BigInt(0)) {
        status = PaymentStatus.PARTIALLY_REFUNDED;
      }
      await tx.payment.update({
        where: { id: p.id },
        data: { status, gatewayStatus, chargebackCents: chargeback },
      });
      // A lost chargeback: that money is gone, so it stops counting towards what it paid for.
      if (taken > BigInt(0)) await this.reconcileTargets(tx, p, -taken);
      await this.record(tx, p.tenantId, p.id, providerName, outcome, {
        amountCents: lost ? taken : disputed,
        currency: p.currency,
        providerRef: ev.providerRef,
        status: ev.disputeStatus,
        payload: ev.disputeRef ? { disputeRef: ev.disputeRef } : undefined,
      });
      return lost ? 'dispute lost' : ev.disputeStatus === 'won' ? 'dispute won' : 'dispute closed without a chargeback';
    });
    if (!result.startsWith('ignored')) {
      await this.notifications.notifyTeam(payment.tenantId, 'finance:payment:read', {
        type: 'SYSTEM', title: lost ? 'A payment dispute was lost' : 'A payment dispute was closed in your favor',
        body: lost ? 'The disputed money went back to the payer.' : 'The money stays with your organization.',
        link: '/finance-payments', data: { paymentId: payment.id },
      });
    }
    return result;
  }

  /**
   * B12: a refund the provider accepted (pending) and later failed. The money is back with the
   * merchant, so the payment stops counting it as refunded and what it paid for counts it as
   * paid again. The refund's own ledger row stays; one REFUND_FAILED row records the reversal,
   * so a repeated event changes nothing. The next refund's reference never repeats an earlier
   * one (R5): it counts attempts, not the refunded total.
   *
   * A refund made at the provider directly (its dashboard) has no row of ours. Its failure is
   * applied by comparing our refunded total with the refunds the provider still holds.
   */
  private async reverseFailedRefund(providerName: string, payment: Payment, ev: WebhookVerification) {
    const refundRef = ev.refundRef;
    if (!refundRef) return 'ignored: no refund id';
    const provider = this.providers.get(providerName);
    // An attempt whose answer was lost is settled first (R4), so its failure is recognised.
    if (provider) await this.settleRefundAttempts(provider, payment);
    const ours = { paymentId: payment.id, type: 'REFUNDED', providerRef: refundRef };
    let elsewhere: { refundedCents: bigint; live: bigint } | undefined;
    if (provider && !(await this.prisma.paymentTransaction.count({ where: ours }))) {
      const { refundedCents } = await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      // A provider that cannot be asked fails the event, so it is delivered again.
      const live = (await provider.listRefunds(payment.gatewayRef ?? ''))
        .filter((r) => r.status !== 'failed' && r.status !== 'canceled')
        .reduce((sum, r) => sum + r.amountCents, BigInt(0));
      elsewhere = { refundedCents: BigInt(refundedCents), live };
    }
    const outcome = await this.inMoneyLocks(payment.id, async (tx, p) => {
      const made = await tx.paymentTransaction.findFirst({ where: ours });
      let recorded = BigInt(made?.amountCents ?? 0);
      if (!made) {
        const inFlight = await tx.paymentTransaction.count({
          where: { paymentId: p.id, type: 'REFUND_ATTEMPT', status: 'PENDING' },
        });
        // This may be the refund being recorded right now, or the total moved since the
        // provider was asked: have the event delivered again rather than guess.
        if (inFlight || (elsewhere && BigInt(p.refundedCents) !== elsewhere.refundedCents)) {
          throw new ServiceUnavailableException('A refund of this payment is still being recorded');
        }
        const excess = elsewhere ? elsewhere.refundedCents - elsewhere.live : BigInt(0);
        const failed = ev.amountCents ?? BigInt(0);
        recorded = excess < failed ? excess : failed;
        if (recorded <= BigInt(0)) return 'ignored: refund not recorded here';
      }
      const reversed = await tx.paymentTransaction.count({
        where: { paymentId: p.id, type: 'REFUND_FAILED', providerRef: refundRef },
      });
      if (reversed) return 'ignored: already reversed';
      const before = BigInt(p.refundedCents);
      const back = recorded > before ? before : recorded;
      const after = before - back;
      // Held money (a dispute, or a capture after cancellation) stays held.
      // A hold that was refunded in full reads REFUNDED; its marker says it was never counted.
      const held =
        p.status === PaymentStatus.DISPUTED || UNCOUNTED_HOLDS.includes(p.gatewayStatus ?? '');
      const row = await tx.payment.update({
        where: { id: p.id },
        data: {
          refundedCents: after,
          status: held
            ? PaymentStatus.DISPUTED
            : after === BigInt(0)
              ? PaymentStatus.COMPLETED
              : PaymentStatus.PARTIALLY_REFUNDED,
        },
      });
      if (countsTowardsTarget(p)) await this.reconcileTargets(tx, p, back);
      const ledger = await this.record(tx, p.tenantId, p.id, providerName, 'REFUND_FAILED', {
        amountCents: back,
        currency: p.currency,
        providerRef: refundRef,
        status: row.status,
        message: `the refund failed at the provider${ev.failureReason ? `: ${ev.failureReason}` : ''}`.slice(0, 400),
        payload: { eventId: ev.eventId, eventCreated: (ev.raw as Record<string, unknown>)?.created ?? null },
      });
      return { before, after, status: row.status, row, ledgerRowId: ledger.id };
    });
    if (typeof outcome === 'string') return outcome;
    await this.audit.log({
      tenantId: payment.tenantId,
      action: 'UPDATE',
      namespace: 'finance',
      resource: 'payment',
      resourceId: payment.id,
      beforeState: { refundedCents: Number(outcome.before) },
      afterState: { refundedCents: Number(outcome.after), status: outcome.status },
      metadata: { eventId: ev.eventId, refundRef, reason: 'refund failed at the provider' },
    });
    await this.announceMoney('refund-failed', outcome.row, outcome.before - outcome.after, outcome.ledgerRowId);
    return 'refund reversed';
  }

  // ── reads ──────────────────────────────────────────────────────────────

  async transactions(tenantId: string, paymentId: string) {
    await this.mustFindPayment(tenantId, paymentId);
    const rows = await this.prisma.paymentTransaction.findMany({
      where: { tenantId, paymentId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r: Record<string, any>) => this.serialize(r));
  }

  /** A payment of the caller's organization, reconciled with its provider while it is open. */
  async findOne(tenantId: string, id: string) {
    const payment = await this.mustFindPayment(tenantId, id);
    const { payment: fresh } = await this.syncWithProvider(payment);
    const transactions = await this.transactions(tenantId, id);
    return { ...this.serialize(fresh), transactions };
  }
}
