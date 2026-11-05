import { ConflictException } from '@nestjs/common';

/** Refuses a refund made against a refunded total that is no longer the current one. */
export function assertRefundBalanceUnchanged(current: bigint, expected?: number) {
  if (expected === undefined || BigInt(expected) === current) return;
  throw new ConflictException({
    code: 'REFUND_BALANCE_CHANGED',
    message: 'Refunds on this payment have changed since you opened it. Nothing more was refunded. Check the payment and try again if more is due.',
  });
}
