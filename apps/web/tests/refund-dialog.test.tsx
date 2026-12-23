import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C18 — what the refund dialog does with each answer to a repeated, unanswered refund.
 * The dialog is rendered once and its form's own submit handler is called, so these run the
 * real handler: what is sent, whether the attempt stays held, and what the person is told.
 */
const seen = vi.hoisted(() => ({ submit: null as null | ((event: unknown) => Promise<void>) }));
const refund = vi.hoisted(() => ({ gateway: vi.fn(), manual: vi.fn() }));
const toast = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }));

vi.mock('sonner', () => ({ toast }));
vi.mock('../lib/auth', () => ({ getStoredUser: () => ({ id: 'staff-1' }) }));
vi.mock('../hooks/use-payments', () => ({ useRefundPayment: () => ({ mutateAsync: refund.gateway }) }));
vi.mock('../hooks/use-finance', () => ({ useRefundPayment: () => ({ mutateAsync: refund.manual }) }));
vi.mock('../components/ui/system', () => ({
  Dialog: ({ children }: any) => {
    seen.submit = children.props.onSubmit;
    return children;
  },
  Alert: ({ title, children }: any) => <div role="alert">{title}: {children}</div>,
  Button: ({ children }: any) => <button>{children}</button>,
  Input: (props: any) => <input defaultValue={props.value} disabled={props.disabled} />,
}));

import { RefundDialog } from '../components/finance/refund-dialog';
import { REFUND_BALANCE_CHANGED_MESSAGE } from '../lib/money-errors';
import { clearIdempotencyKeys, heldRefund, holdRefund } from '../lib/idempotency-key';

const refused = (status: number, code: string, message = 'server text') => ({ response: { status, data: { success: false, error: { code, message } } } });
const payment = { id: 'pay-1', gateway: 'stripe', status: 'COMPLETED', amountCents: 100_000, refundedCents: 0, currency: 'SAR' };
const attempt = { key: 'key-1', amountInput: '250', amount: 250, reason: 'Duplicate charge', expectedRefundedCents: 0, owner: 'staff-1' };
const onDone = vi.fn();
const onClose = vi.fn();

const open = (p: any = payment) => renderToStaticMarkup(<RefundDialog payment={p} onClose={onClose} onDone={onDone} />);
const submit = () => seen.submit!({ preventDefault: () => {} });
const isHeld = () => heldRefund('pay-1', 'staff-1') !== null;

beforeEach(() => {
  clearIdempotencyKeys();
  for (const fn of [refund.gateway, refund.manual, toast.info, toast.success, toast.error, onDone, onClose]) fn.mockReset();
});

describe('repeating a refund that never got an answer (C18)', () => {
  beforeEach(() => holdRefund('pay-1', { ...attempt }));

  it('reopens as unconfirmed, with the amount locked', () => {
    const html = open();
    expect(html).toContain('Refund not confirmed');
    expect(html).toContain('Try again');
    expect(html.match(/<input[^>]*disabled/g)).toHaveLength(2);
  });

  it('repeats the same refund: same key, amount and expected balance', async () => {
    refund.gateway.mockResolvedValue({ id: 'pay-1', replayed: true });
    open({ ...payment, refundedCents: 25_000 });
    await submit();
    expect(refund.gateway).toHaveBeenCalledTimes(1);
    expect(refund.gateway).toHaveBeenCalledWith({ id: 'pay-1', amount: 250, reason: 'Duplicate charge', expectedRefundedCents: 0, idempotencyKey: 'key-1' });
    expect(refund.manual).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith('This refund had already gone through. No second refund was made.');
    expect(isHeld()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays held and open while the outcome is still unknown', async () => {
    for (const e of [refused(503, 'REFUND_OUTCOME_UNKNOWN'), refused(409, 'IDEMPOTENT_REQUEST_IN_PROGRESS'), new Error('Network Error')]) {
      refund.gateway.mockRejectedValueOnce(e);
      open();
      await submit();
      expect(isHeld()).toBe(true);
    }
    expect(onClose).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('stays held when a guard refuses the retry, which proves nothing about the first attempt', async () => {
    for (const e of [refused(401, 'UNAUTHORIZED'), refused(403, 'FORBIDDEN'), refused(429, 'TOO_MANY_REQUESTS')]) {
      refund.gateway.mockRejectedValueOnce(e);
      open();
      await submit();
      expect(isHeld()).toBe(true);
    }
    expect(onClose).not.toHaveBeenCalled();
  });

  it('REFUND_BALANCE_CHANGED: releases, reloads, closes and warns that the first attempt may have gone through', async () => {
    refund.gateway.mockRejectedValue(refused(409, 'REFUND_BALANCE_CHANGED'));
    open();
    await submit();
    expect(isHeld()).toBe(false);
    expect(toast.info).toHaveBeenCalledWith(REFUND_BALANCE_CHANGED_MESSAGE);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('another definite refusal releases it and reloads the payment, and stays open to show why', async () => {
    refund.gateway.mockRejectedValue(refused(400, 'BAD_REQUEST', 'Payment is already fully refunded'));
    open();
    await submit();
    expect(isHeld()).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a double submit sends one refund', async () => {
    let answer: (value: unknown) => void = () => {};
    refund.gateway.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    open();
    const first = submit();
    await submit();
    answer({ id: 'pay-1' });
    await first;
    expect(refund.gateway).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});

describe('a new refund (C18)', () => {
  it('without a reason sends nothing', async () => {
    open();
    await submit();
    expect(refund.gateway).not.toHaveBeenCalled();
    expect(isHeld()).toBe(false);
  });

  it('a cash payment is refunded through the manual route', async () => {
    holdRefund('pay-1', { ...attempt });
    refund.manual.mockResolvedValue({ id: 'pay-1' });
    open({ ...payment, gateway: 'cash' });
    await submit();
    expect(refund.manual).toHaveBeenCalledTimes(1);
    expect(refund.gateway).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Refund recorded');
  });
});
