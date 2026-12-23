import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithDbContext } from '../../prisma/db-context';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PaymentsService } from './payments.service';
import { SandboxProvider } from './providers/sandbox.provider';
import { StripeProvider } from './providers/stripe.provider';

// B29: on account deletion the provider customer keeps no personal details. No network:
// Stripe is a mock client, and placeholder test keys only.
const USER = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

describe('StripeProvider.redactCustomer (no network)', () => {
  it('blanks the personal fields, marks the customer deleted and keeps it', async () => {
    const update = vi.fn().mockResolvedValue({ id: 'cus_1' });
    const del = vi.fn();
    const stripe = new StripeProvider(
      { secretKey: 'sk_test_unit', webhookSecret: 'whsec_unit', publishableKey: 'pk_test_unit' },
      { customers: { update, del } } as never,
    );
    await stripe.redactCustomer('cus_1');
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('cus_1', {
      name: '',
      email: '',
      phone: '',
      description: '',
      address: '',
      shipping: '',
      metadata: { deleted: 'true' },
    });
    // Only the `deleted` key is sent, so Stripe keeps `metadata.reference` for reconciliation.
    expect(del).not.toHaveBeenCalled();
  });

  it('passes a provider error up to the caller', async () => {
    const update = vi.fn().mockRejectedValue(new Error('No such customer'));
    const stripe = new StripeProvider(
      { secretKey: 'sk_test_unit', webhookSecret: 'whsec_unit', publishableKey: 'pk_test_unit' },
      { customers: { update } } as never,
    );
    await expect(stripe.redactCustomer('cus_x')).rejects.toThrow('No such customer');
  });
});

describe('SandboxProvider.redactCustomer', () => {
  it('is a no-op', async () => {
    await expect(new SandboxProvider('unit-secret').redactCustomer()).resolves.toBeUndefined();
  });
});

describe('PaymentsService.redactCustomerRecords', () => {
  afterEach(() => vi.restoreAllMocks());

  const rows = [
    { provider: 'stripe', providerCustomerId: 'cus_ok', livemode: false },
    { provider: 'stripe', providerCustomerId: 'cus_bad', livemode: false },
    { provider: 'stripe', providerCustomerId: 'cus_live', livemode: true },
    { provider: 'sandbox', providerCustomerId: 'sb_1', livemode: false },
  ];

  function serviceWith(findMany = vi.fn().mockResolvedValue(rows)) {
    const prisma = { paymentCustomer: { findMany } } as unknown as PrismaService;
    const config = new ConfigService({
      NODE_ENV: 'test',
      PAYMENT_SANDBOX_ENABLED: 'true',
      SANDBOX_WEBHOOK_SECRET: 'unit-secret',
      STRIPE_SECRET_KEY: 'sk_test_unit',
      STRIPE_WEBHOOK_SECRET: 'whsec_unit',
      STRIPE_PUBLISHABLE_KEY: 'pk_test_unit',
    });
    return { service: new PaymentsService(prisma, config, {} as AuditService, {} as never, {} as never), findMany };
  }

  it('redacts each reachable customer, counts a failure and never throws', async () => {
    const stripeRedact = vi
      .spyOn(StripeProvider.prototype, 'redactCustomer')
      .mockImplementation(async (id) => {
        if (id === 'cus_bad') throw new Error('Stripe is down');
      });
    const sandboxRedact = vi.spyOn(SandboxProvider.prototype, 'redactCustomer');
    const { service, findMany } = serviceWith();

    const result = await runWithDbContext({ scope: 'tenant', userId: USER }, () =>
      service.redactCustomerRecords(USER),
    );

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: USER } }));
    // A test key cannot reach a live-mode customer, so that one is skipped, not failed.
    expect(result).toEqual({ redacted: 2, failed: 1, skipped: 1 });
    expect(stripeRedact.mock.calls.map(([id]) => id)).toEqual(['cus_ok', 'cus_bad']);
    expect(sandboxRedact.mock.calls).toEqual([['sb_1']]);
  });

  it('runs for a system-scoped caller too', async () => {
    vi.spyOn(StripeProvider.prototype, 'redactCustomer').mockResolvedValue();
    const { service } = serviceWith(
      vi.fn().mockResolvedValue([{ provider: 'stripe', providerCustomerId: 'cus_ok', livemode: false }]),
    );
    const result = await runWithDbContext({ scope: 'system' }, () =>
      service.redactCustomerRecords(USER),
    );
    expect(result).toEqual({ redacted: 1, failed: 0, skipped: 0 });
  });

  it('says so instead of reporting nothing when the caller cannot see the rows', async () => {
    const stripeRedact = vi.spyOn(StripeProvider.prototype, 'redactCustomer');
    const { service, findMany } = serviceWith();
    const other = await runWithDbContext({ scope: 'tenant', userId: OTHER }, () =>
      service.redactCustomerRecords(USER),
    );
    const none = await service.redactCustomerRecords(USER);
    expect(other).toEqual({ redacted: 0, failed: 0, skipped: 0, scopeDenied: true });
    expect(none).toEqual(other);
    expect(findMany).not.toHaveBeenCalled();
    expect(stripeRedact).not.toHaveBeenCalled();
  });

  it('counts a failed lookup instead of throwing', async () => {
    const { service } = serviceWith(vi.fn().mockRejectedValue(new Error('connection lost')));
    const result = await runWithDbContext({ scope: 'tenant', userId: USER }, () =>
      service.redactCustomerRecords(USER),
    );
    expect(result).toEqual({ redacted: 0, failed: 1, skipped: 0 });
  });
});
