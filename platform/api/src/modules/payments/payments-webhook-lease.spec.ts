import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentWebhookEvent, Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PaymentsService } from './payments.service';
import { SandboxProvider } from './providers/sandbox.provider';

const SECRET = 'webhook-lease-unit-secret';
const raw = (id: string) => JSON.stringify({ id, type: 'provider.notice', data: {} });
const signature = (body: string) => new SandboxProvider(SECRET).sign(body);

const event = (overrides: Partial<PaymentWebhookEvent> = {}): PaymentWebhookEvent => ({
  id: '11111111-1111-4111-8111-111111111111',
  provider: 'sandbox',
  eventId: 'evt_lease',
  type: 'provider.notice',
  paymentId: null,
  tenantId: null,
  signature: null,
  payload: {},
  processedAt: null,
  result: null,
  processingToken: null,
  processingExpiresAt: null,
  attemptCount: 1,
  createdAt: new Date(),
  ...overrides,
});

const uniqueConflict = () =>
  new Prisma.PrismaClientKnownRequestError('duplicate webhook event', {
    code: 'P2002',
    clientVersion: Prisma.prismaVersion.client,
  });

function serviceFor(current: PaymentWebhookEvent, claimCount: 0 | 1) {
  const delegate = {
    create: vi.fn().mockRejectedValue(uniqueConflict()),
    updateMany: vi
      .fn()
      .mockResolvedValueOnce({ count: claimCount })
      .mockResolvedValueOnce({ count: 1 }),
    findUnique: vi.fn().mockResolvedValue(current),
    findUniqueOrThrow: vi.fn().mockResolvedValue(current),
  };
  const prisma = {
    payment: { findFirst: vi.fn().mockResolvedValue(null) },
    paymentWebhookEvent: delegate,
  } as unknown as PrismaService;
  const config = new ConfigService({
    NODE_ENV: 'test',
    PAYMENT_SANDBOX_ENABLED: 'true',
    SANDBOX_WEBHOOK_SECRET: SECRET,
  });
  const service = new PaymentsService(prisma, config, {} as AuditService, {} as never, {} as never);
  return { service, delegate };
}

describe('PaymentsService webhook processing lease', () => {
  it('claims and processes a young unprocessed legacy row instead of acknowledging it as a duplicate', async () => {
    const existing = event({ createdAt: new Date(), processingExpiresAt: null });
    const { service, delegate } = serviceFor(existing, 1);
    const body = raw(existing.eventId);

    await expect(service.handleWebhook('sandbox', body, signature(body))).resolves.toMatchObject({
      duplicate: false,
      result: 'no matching payment',
    });
    expect(delegate.updateMany).toHaveBeenCalledTimes(2);
    expect(delegate.updateMany.mock.calls[0][0].where).toMatchObject({
      provider: 'sandbox',
      eventId: existing.eventId,
      processedAt: null,
    });
    expect(delegate.updateMany.mock.calls[1][0].data).toMatchObject({
      processedAt: expect.any(Date),
      result: 'no matching payment',
      processingToken: null,
      processingExpiresAt: null,
    });
  });

  it('reclaims an expired processing lease and completes the retry', async () => {
    const existing = event({
      processingToken: 'crashed-worker',
      processingExpiresAt: new Date(Date.now() - 1_000),
    });
    const { service, delegate } = serviceFor(existing, 1);
    const body = raw(existing.eventId);

    await expect(service.handleWebhook('sandbox', body, signature(body))).resolves.toMatchObject({
      duplicate: false,
      result: 'no matching payment',
    });
    const claim = delegate.updateMany.mock.calls[0][0];
    expect(claim.where.OR).toEqual([
      { processingExpiresAt: null },
      { processingExpiresAt: { lte: expect.any(Date) } },
    ]);
    expect(claim.data).toMatchObject({
      processingToken: expect.any(String),
      processingExpiresAt: expect.any(Date),
      attemptCount: { increment: 1 },
    });
  });

  it('returns a retryable error for a concurrent delivery with an active lease', async () => {
    const existing = event({
      processingToken: 'active-worker',
      processingExpiresAt: new Date(Date.now() + 60_000),
    });
    const { service, delegate } = serviceFor(existing, 0);
    const body = raw(existing.eventId);

    await expect(service.handleWebhook('sandbox', body, signature(body))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(delegate.updateMany).toHaveBeenCalledTimes(1);
  });

  it('allows exactly one of two concurrent retries to claim a stale lease', async () => {
    let current = event({
      processingToken: 'crashed-worker',
      processingExpiresAt: new Date(Date.now() - 1_000),
    });
    const delegate = {
      create: vi.fn().mockRejectedValue(uniqueConflict()),
      updateMany: vi.fn(
        async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const where = args.where as {
            processingToken?: string;
            processedAt?: null;
          };
          if (!where.processingToken) {
            const claimable =
              current.processedAt === null &&
              (current.processingExpiresAt === null ||
                current.processingExpiresAt.getTime() <= Date.now());
            if (!claimable) return { count: 0 };
            current = {
              ...current,
              processingToken: String(args.data.processingToken),
              processingExpiresAt: args.data.processingExpiresAt as Date,
              attemptCount: current.attemptCount + 1,
            };
            return { count: 1 };
          }
          if (current.processedAt !== null || current.processingToken !== where.processingToken)
            return { count: 0 };
          current = {
            ...current,
            processedAt: args.data.processedAt as Date,
            result: String(args.data.result),
            processingToken: null,
            processingExpiresAt: null,
          };
          return { count: 1 };
        },
      ),
      findUnique: vi.fn(async () => current),
      findUniqueOrThrow: vi.fn(async () => current),
    };
    const prisma = {
      payment: { findFirst: vi.fn().mockResolvedValue(null) },
      paymentWebhookEvent: delegate,
    } as unknown as PrismaService;
    const service = new PaymentsService(
      prisma,
      new ConfigService({
        NODE_ENV: 'test',
        PAYMENT_SANDBOX_ENABLED: 'true',
        SANDBOX_WEBHOOK_SECRET: SECRET,
      }),
      {} as AuditService,
      {} as never,
      {} as never,
    );
    const body = raw(current.eventId);

    const results = await Promise.allSettled([
      service.handleWebhook('sandbox', body, signature(body)),
      service.handleWebhook('sandbox', body, signature(body)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(results.find((r) => r.status === 'fulfilled')).toMatchObject({
      value: { duplicate: false, result: 'no matching payment' },
    });
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected).toMatchObject({ reason: expect.any(ServiceUnavailableException) });
    expect(current.processedAt).toBeInstanceOf(Date);
    expect(current.attemptCount).toBe(2);
  });

  it('acknowledges a replay only after the durable row is marked processed', async () => {
    const existing = event({
      processedAt: new Date(),
      result: 'refund synced',
      processingToken: null,
      processingExpiresAt: null,
    });
    const { service, delegate } = serviceFor(existing, 0);
    const body = raw(existing.eventId);

    await expect(service.handleWebhook('sandbox', body, signature(body))).resolves.toMatchObject({
      duplicate: true,
      result: 'refund synced',
    });
    expect(delegate.updateMany).toHaveBeenCalledTimes(1);
  });
});
