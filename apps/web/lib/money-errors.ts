import { apiErrorMessage } from '@/lib/api-error';
import { apiErrorCode } from '@/lib/account-deletion';

/**
 * What a refused refund or invoice write tells the person (C18, money lane contract):
 *   503 REFUND_OUTCOME_UNKNOWN   — not final: the refund is held until a definite answer (see writeOutcomeUnknown).
 *   409 REFUND_BALANCE_CHANGED   — the refunded total moved first: reload. After an unanswered attempt, the refund
 *                                  that moved it can be that attempt itself, so never say nothing was refunded.
 *   400 REFUND_PROTECTION_REQUIRED — sent without an Idempotency-Key or expectedRefundedCents. The dialog
 *                                  always sends both, so this means an outdated page: reload.
 *   409 BOOKING_HAS_LIVE_INVOICE — the booking already has a live invoice.
 *   409 CONFLICT                 — the code of every other conflict (an open dispute, a changed invoice, a
 *                                  duplicate), so the server's own message says which one.
 */
export const REFUND_BALANCE_CHANGED_MESSAGE =
  'The refunded balance changed after this was opened, so no new refund was made. An earlier attempt may already have gone through. Reload and check the refunded amount before refunding anything more.';
export const REFUND_PROTECTION_MESSAGE = 'This page is out of date, so the refund was not sent. Reload the page and try again.';
export const LIVE_INVOICE_MESSAGE = 'This booking already has an open invoice, so no second one was created. Reload to see it, or void it first.';
export const INVOICE_CONFLICT_MESSAGE = 'This invoice was changed somewhere else while you were editing, so your changes were not saved. Reload it and try again.';

export function refundProblem(error: unknown): string {
  switch (apiErrorCode(error)) {
    case 'REFUND_BALANCE_CHANGED':
      return REFUND_BALANCE_CHANGED_MESSAGE;
    case 'REFUND_PROTECTION_REQUIRED':
      return REFUND_PROTECTION_MESSAGE;
    default:
      return apiErrorMessage(error, 'The refund could not be completed. Nothing was changed.');
  }
}

/** True when the refund dialog's figures are stale and must be reloaded before another try. */
export function refundNeedsReload(error: unknown): boolean {
  const code = apiErrorCode(error);
  return code === 'REFUND_BALANCE_CHANGED' || code === 'REFUND_PROTECTION_REQUIRED';
}

export function invoiceWriteProblem(error: unknown, fallback: string): string {
  const status = (error as any)?.response?.status;
  const code = apiErrorCode(error);
  if (code === 'BOOKING_HAS_LIVE_INVOICE') return LIVE_INVOICE_MESSAGE;
  const explained = !!(error as any)?.response?.data?.error?.message;
  if (status === 409 && !explained) return INVOICE_CONFLICT_MESSAGE;
  return apiErrorMessage(error, fallback);
}
