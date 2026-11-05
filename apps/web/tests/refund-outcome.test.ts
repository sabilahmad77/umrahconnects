import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeOutcomeUnknown, writeRefusedByHandler } from '../lib/api-error';
import { clearIdempotencyKeys, heldRefund, holdRefund, releaseRefund } from '../lib/idempotency-key';

const root = join(__dirname, '..');
const source = (file: string) => readFileSync(join(root, file), 'utf8');

describe('a refund whose answer never arrived', () => {
  it('counts a missing answer or any 5xx as unknown', () => {
    expect(writeOutcomeUnknown(new Error('Network Error'))).toBe(true);
    expect(writeOutcomeUnknown({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 504, data: '<html>Gateway Timeout</html>' } })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE' } } } })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 409, data: { error: { code: 'IDEMPOTENT_REQUEST_IN_PROGRESS' } } } })).toBe(true);
    expect(writeOutcomeUnknown({ response: { status: 400, data: { error: { code: 'BAD_REQUEST' } } } })).toBe(false);
  });

  it('only a refusal from the handler proves the earlier attempt did nothing', () => {
    expect(writeRefusedByHandler({ response: { status: 400, data: { error: { code: 'BAD_REQUEST' } } } })).toBe(true);
    expect(writeRefusedByHandler({ response: { status: 409, data: { error: { code: 'CONFLICT' } } } })).toBe(true);
    for (const status of [401, 403, 429, 500, 503]) {
      expect(writeRefusedByHandler({ response: { status, data: { error: { code: 'X' } } } })).toBe(false);
    }
    expect(writeRefusedByHandler({ response: { status: 409, data: { error: { code: 'IDEMPOTENT_REQUEST_IN_PROGRESS' } } } })).toBe(false);
    expect(writeRefusedByHandler(new Error('Network Error'))).toBe(false);
  });

  it('holds the attempt beyond the dialog until released, and forgets it when the session ends', () => {
    const attempt = { key: 'k-1', amountInput: '5', amount: 5, reason: 'Duplicate', expectedRefundedCents: 0, owner: 'u-1' };
    holdRefund('pay-1', attempt);
    expect(heldRefund('pay-1', 'u-1')).toMatchObject(attempt);
    expect(heldRefund('pay-2', 'u-1')).toBeNull();
    expect(heldRefund('pay-1', 'u-2')).toBeNull();
    expect(heldRefund('pay-1', 'u-1')).not.toBeNull();
    releaseRefund('pay-1');
    expect(heldRefund('pay-1', 'u-1')).toBeNull();
    holdRefund('pay-1', attempt);
    clearIdempotencyKeys();
    expect(heldRefund('pay-1', 'u-1')).toBeNull();
  });

  it('a retry keeps the first claim time, so the hold cannot outlive the server key', () => {
    const at = Date.now() - 24 * 60 * 60 * 1000;
    holdRefund('pay-3', { key: 'k', amountInput: '1', amount: 1, reason: 'Old', expectedRefundedCents: 0, at });
    expect(heldRefund('pay-3')).toBeNull();
  });

  it('the shared client keeps a key the caller supplies', () => {
    expect(source('lib/api.ts')).toMatch(/typeof supplied === 'string' \? supplied : idempotencyKeyFor/);
  });

  it('the dialog resumes a held attempt, holds before sending and locks the fields meanwhile', () => {
    const dialog = source('components/finance/refund-dialog.tsx');
    expect(dialog).toMatch(/useState\(\(\) => heldRefund\(payment\.id, owner\)\)/);
    expect(dialog).toMatch(/const other = held \? null : heldRefund\(payment\.id, owner\)/);
    expect(dialog).toMatch(/expectedRefundedCents: Number\(payment\.refundedCents/);
    expect(dialog.indexOf('holdRefund(payment.id, attempt)')).toBeLessThan(dialog.indexOf('mutateAsync(send)'));
    expect(dialog).toMatch(/writeOutcomeUnknown\(e\) \|\| \(held && !writeRefusedByHandler\(e\)\)/);
    expect(dialog.match(/disabled=\{outcomeUnknown\}/g)).toHaveLength(2);
  });
});
