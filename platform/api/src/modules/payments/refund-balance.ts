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

/**
 * B8: a refund must carry something that tells a repeat from a second refund: an
 * Idempotency-Key (the same attempt is answered once) or `?expectedRefundedCents=` (a repeat
 * finds the refunded total moved and is refused). Without either, a retried request refunds
 * again, so it is refused before anything is read or moved.
 */
export function assertRefundProtected(idempotencyKey: string | string[] | undefined, expected?: number) {
  if (expected !== undefined) return;
  const key = Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey;
  if (typeof key === 'string' && key.trim()) return;
  throw new BadRequestException({
    code: 'REFUND_PROTECTION_REQUIRED',
    message:
      'Send an Idempotency-Key header or ?expectedRefundedCents= (the refunded total you saw) with a refund, so a repeated request cannot refund twice.',
  });
}
