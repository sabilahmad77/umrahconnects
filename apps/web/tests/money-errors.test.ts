import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C18 — the money lane's refund and invoice contract (API mocked):
 *   503 REFUND_OUTCOME_UNKNOWN is not final; 409 REFUND_BALANCE_CHANGED means reload;
 *   400 REFUND_PROTECTION_REQUIRED without an Idempotency-Key or expectedRefundedCents;
 *   409 BOOKING_HAS_LIVE_INVOICE / CONFLICT on invoice create or edit.
 */
const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../lib/api', () => ({ apiClient: { post: api.post } }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (opts: any) => opts,
}));

import { writeOutcomeUnknown, writeRefusedByHandler } from '../lib/api-error';
import {
  INVOICE_CONFLICT_MESSAGE,
  LIVE_INVOICE_MESSAGE,
  REFUND_BALANCE_CHANGED_MESSAGE,
  REFUND_PROTECTION_MESSAGE,
  invoiceWriteProblem,
  refundNeedsReload,
  refundProblem,
} from '../lib/money-errors';
import { useRefundPayment as useManualRefund } from '../hooks/use-finance';
import { useRefundPayment as useGatewayRefund } from '../hooks/use-payments';

const refused = (status: number, code?: string, message?: string) => ({ response: { status, data: { success: false, error: { ...(code ? { code } : {}), ...(message ? { message } : {}) } } } });
const source = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

beforeEach(() => {
  api.post.mockReset();
});

describe('refund outcome (C18)', () => {
  it('503 REFUND_OUTCOME_UNKNOWN is not final: the attempt stays held', () => {
    expect(writeOutcomeUnknown(refused(503, 'REFUND_OUTCOME_UNKNOWN'))).toBe(true);
    expect(writeRefusedByHandler(refused(503, 'REFUND_OUTCOME_UNKNOWN'))).toBe(false);
    // By code too, whatever status carries it.
    expect(writeOutcomeUnknown(refused(409, 'REFUND_OUTCOME_UNKNOWN'))).toBe(true);
  });

  it('the held message says it waits for a definite answer', () => {
    expect(source('components/finance/refund-dialog.tsx')).toMatch(/held until there is a definite answer/);
  });

  it('409 REFUND_BALANCE_CHANGED says the balance changed and asks for a reload', () => {
    const e = refused(409, 'REFUND_BALANCE_CHANGED', 'Balance changed');
    expect(writeRefusedByHandler(e)).toBe(true);
    expect(refundProblem(e)).toBe(REFUND_BALANCE_CHANGED_MESSAGE);
    expect(REFUND_BALANCE_CHANGED_MESSAGE).toMatch(/balance changed/i);
    expect(REFUND_BALANCE_CHANGED_MESSAGE).toMatch(/Reload/);
    // After an unanswered attempt, that attempt can be what moved the balance: never invite a second refund.
    expect(REFUND_BALANCE_CHANGED_MESSAGE).toMatch(/earlier attempt may already have gone through/);
    expect(REFUND_BALANCE_CHANGED_MESSAGE).not.toMatch(/nothing was refunded|then try again/i);
    expect(refundNeedsReload(e)).toBe(true);
  });

  it('400 REFUND_PROTECTION_REQUIRED asks for a reload, and other refusals keep the server message', () => {
    expect(refundProblem(refused(400, 'REFUND_PROTECTION_REQUIRED'))).toBe(REFUND_PROTECTION_MESSAGE);
    expect(refundNeedsReload(refused(400, 'REFUND_PROTECTION_REQUIRED'))).toBe(true);
    expect(refundProblem(refused(400, 'BAD_REQUEST', 'Amount exceeds the refundable balance'))).toBe('Amount exceeds the refundable balance');
    expect(refundNeedsReload(refused(400, 'BAD_REQUEST'))).toBe(false);
  });

  it('the dialog shows these messages and reloads on a stale balance', () => {
    const dialog = source('components/finance/refund-dialog.tsx');
    expect(dialog).toContain('setError(refundProblem(e));');
    expect(dialog).toMatch(/if \(refundNeedsReload\(e\)\) \{\s*toast\.info\(refundProblem\(e\)\);\s*onDone\(\);/);
  });
});

describe('refund requests always carry both protections (C18)', () => {
  it('a manual refund sends the Idempotency-Key header and expectedRefundedCents', async () => {
    api.post.mockResolvedValue({ status: 201, headers: {}, data: { success: true, data: { id: 'p1' } } });
    const mutation: any = useManualRefund();
    await mutation.mutationFn({ id: 'p1', amount: 250, reason: 'Cancelled night', expectedRefundedCents: 0, idempotencyKey: 'key-1' });
    expect(api.post).toHaveBeenCalledWith(
      '/finance/payments/p1/refund',
      { amount: 250, reason: 'Cancelled night' },
      { params: { expectedRefundedCents: 0 }, headers: { 'Idempotency-Key': 'key-1' } },
    );
  });

  it('a card refund sends both, and reports a replayed answer as a replay', async () => {
    api.post.mockResolvedValue({ status: 201, headers: { 'idempotent-replay': 'true' }, data: { success: true, data: { id: 'p2' } } });
    const mutation: any = useGatewayRefund();
    const result = await mutation.mutationFn({ id: 'p2', amount: 10, reason: 'Duplicate charge', expectedRefundedCents: 500, idempotencyKey: 'key-2' });
    expect(api.post).toHaveBeenCalledWith(
      '/payments/p2/refund',
      { amount: 10, reason: 'Duplicate charge' },
      { params: { expectedRefundedCents: 500 }, headers: { 'Idempotency-Key': 'key-2' } },
    );
    expect(result.replayed).toBe(true);
  });

  it('both refund hooks require them by type, and the gateway hook sends them the same way', () => {
    for (const file of ['hooks/use-finance.ts', 'hooks/use-payments.ts']) {
      const src = source(file);
      expect(src).toMatch(/expectedRefundedCents: number;?\s*idempotencyKey: string/);
      expect(src).toContain("{ params: { expectedRefundedCents }, headers: { 'Idempotency-Key': idempotencyKey } }");
    }
    expect(source('components/finance/refund-dialog.tsx')).toMatch(/expectedRefundedCents: attempt\.expectedRefundedCents, idempotencyKey: attempt\.key/);
  });
});

describe('invoice create and edit conflicts (C18)', () => {
  it('409 BOOKING_HAS_LIVE_INVOICE says the booking already has an open invoice', () => {
    expect(invoiceWriteProblem(refused(409, 'BOOKING_HAS_LIVE_INVOICE', 'raw'), 'x')).toBe(LIVE_INVOICE_MESSAGE);
  });

  it('a 409 without an explanation says the invoice changed elsewhere', () => {
    expect(invoiceWriteProblem(refused(409, 'CONFLICT'), 'x')).toBe(INVOICE_CONFLICT_MESSAGE);
    expect(invoiceWriteProblem(refused(409), 'x')).toBe(INVOICE_CONFLICT_MESSAGE);
  });

  it('CONFLICT is every other conflict too, so the reason the server gives is kept', () => {
    // The API's own texts: booking-money.ts, finance.service.ts and http-exception.filter.ts.
    for (const reason of [
      'A payment on this booking is under dispute. Resolve the dispute before invoicing it.',
      'This invoice changed meanwhile. Refresh and try again.',
      'A record with these values already exists',
    ]) {
      expect(invoiceWriteProblem(refused(409, 'CONFLICT', reason), 'x')).toBe(reason);
    }
    expect(invoiceWriteProblem(refused(409, 'IDEMPOTENT_REQUEST_IN_PROGRESS', 'An identical request is still being processed. Try again in a moment.'), 'x')).toMatch(/still being processed/);
  });

  it('anything else keeps the server message or the fallback', () => {
    expect(invoiceWriteProblem(refused(400, 'VALIDATION', 'Due date is in the past'), 'fallback')).toBe('Due date is in the past');
    expect(invoiceWriteProblem(new Error(''), 'The invoice could not be saved.')).toBe('The invoice could not be saved.');
  });

  it('create, edit and create-from-booking all use it', () => {
    expect(source('components/finance/finance-view.tsx')).toContain("invoiceWriteProblem(err, 'The invoice could not be created.')");
    expect(source('components/finance/invoice-detail.tsx')).toContain("invoiceWriteProblem(e, 'The invoice could not be saved.')");
    expect(source('components/bookings/booking-detail.tsx')).toContain("invoiceWriteProblem(e, 'The invoice could not be created.')");
  });
});
