import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * `?expectedRefundedCents=` on a refund: the refunded total the person was looking at. It is
 * a query parameter because it is not part of what the refund is. Repeating the same refund
 * must still match its Idempotency-Key fingerprint, which covers the body only.
 */
export function parseExpectedRefundedCents(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new BadRequestException('expectedRefundedCents must be a non-negative integer');
  return value;
}

/** Refuses a refund made against a refunded total that is no longer the current one. */
export function assertRefundBalanceUnchanged(current: bigint, expected?: number) {
  if (expected === undefined || BigInt(expected) === current) return;
  throw new ConflictException({
    code: 'REFUND_BALANCE_CHANGED',
    message: 'Refunds on this payment have changed since you opened it. Nothing more was refunded. Check the payment and try again if more is due.',
  });
}
