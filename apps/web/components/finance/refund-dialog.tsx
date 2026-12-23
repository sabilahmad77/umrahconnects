'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { writeOutcomeUnknown, writeRefusedByHandler } from '@/lib/api-error';
import { refundNeedsReload, refundProblem } from '@/lib/money-errors';
import { getStoredUser } from '@/lib/auth';
import { heldRefund, holdRefund, idempotencyKeyFor, releaseRefund, type HeldRefund } from '@/lib/idempotency-key';
import { Alert, Button, Dialog, Input } from '@/components/ui/system';
import { useRefundPayment as useGatewayRefund } from '@/hooks/use-payments';
import { useRefundPayment as useManualRefund } from '@/hooks/use-finance';
import {
  amountProblem,
  centsToInput,
  centsToMajor,
  formatAmount,
  parseMajorToCents,
} from './money';

const PROVIDER_GATEWAYS = ['sandbox', 'stripe'];

const UNKNOWN_OUTCOME =
  'No definite answer came back, so this refund may or may not have gone through. It is held until there is a definite answer: trying again is safe, because it repeats the same refund and cannot pay twice.';

export const isGatewayPayment = (p: { gateway?: string | null }) =>
  PROVIDER_GATEWAYS.includes(String(p?.gateway ?? '').toLowerCase());

/** Why the money kept differs from the amount asked for: a lost dispute, or a different capture. */
export function PaymentDifferences({ payment: p, fallbackCurrency = 'SAR' }: { payment: any; fallbackCurrency?: string }) {
  const currency = p.capturedCurrency ?? p.currency ?? fallbackCurrency;
  const captured = p.capturedCents == null ? null : Number(p.capturedCents);
  const lost = Number(p.chargebackCents ?? 0);
  const differs = captured !== null && (captured !== Number(p.amountCents) || currency !== (p.currency ?? currency));
  return (
    <>
      {differs && (
        <span className="block text-xs font-normal text-orange-800">
          {formatAmount(captured, currency)} actually taken
        </span>
      )}
      {lost > 0 && (
        <span className="block text-xs font-normal text-red-700">
          −{formatAmount(lost, currency)} lost in a dispute
        </span>
      )}
    </>
  );
}

/**
 * Money captured after its booking or invoice was closed (F1), or in another amount than the
 * payment asked for: held, never counted, and waiting for exactly one thing — its refund.
 */
export const isHeldForRefund = (p: { status?: string; gatewayStatus?: string | null }) =>
  p.status === 'DISPUTED' && ['CAPTURED_AFTER_CANCEL', 'AMOUNT_MISMATCH'].includes(String(p.gatewayStatus));

/**
 * What a customer's payment still brings in, by the server's rules: an open dispute counts, a hold
 * waiting for its refund does not, and money paid to a supplier is not income.
 */
export const keptCents = (p: any): number =>
  ['VENDOR', 'CREDIT_NOTE'].includes(String(p.invoice?.type)) ||
  !(['COMPLETED', 'PARTIALLY_REFUNDED'].includes(p.status) || (p.status === 'DISPUTED' && p.gatewayStatus === 'DISPUTE_OPEN' && p.paidAt))
    ? 0
    : Number(p.amountCents) - Number(p.refundedCents ?? 0) - Number(p.chargebackCents ?? 0);

/** Captured money that can still be returned. */
export const refundableCents = (p: {
  amountCents?: number;
  /** What the provider took, when that differs from the amount. */
  capturedCents?: number | null;
  refundedCents?: number;
  /** Taken back by lost disputes, so no longer refundable. */
  chargebackCents?: number;
  status?: string;
  gatewayStatus?: string | null;
}) =>
  ['COMPLETED', 'PARTIALLY_REFUNDED'].includes(String(p.status)) || isHeldForRefund(p)
    ? Math.max(0, Number(p.capturedCents ?? p.amountCents ?? 0) - Number(p.refundedCents ?? 0) - Number(p.chargebackCents ?? 0))
    : 0;

/**
 * Refund all or part of one payment. Card payments are refunded through their
 * provider (POST /payments/:id/refund); manual ones are recorded as refunded
 * (POST /finance/payments/:id/refund). The server re-checks the refundable
 * balance, so a stale screen can never refund more than was paid.
 */
export function RefundDialog({
  payment,
  onClose,
  onDone,
}: {
  payment: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const gateway = isGatewayPayment(payment);
  const gatewayRefund = useGatewayRefund();
  const manualRefund = useManualRefund();
  const refundable = refundableCents(payment);
  const currency = payment.capturedCurrency ?? payment.currency ?? 'SAR';
  // An earlier attempt on this payment that never got a definite answer: only repeating it is safe.
  const owner = getStoredUser()?.id;
  const [held, setHeld] = useState(() => heldRefund(payment.id, owner));
  const [amount, setAmount] = useState(held?.amountInput ?? centsToInput(refundable));
  const [reason, setReason] = useState(held?.reason ?? '');
  const [error, setError] = useState<string | null>(held ? UNKNOWN_OUTCOME : null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const outcomeUnknown = !!held;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    // Another tab may have started one since this dialog opened.
    const other = held ? null : heldRefund(payment.id, owner);
    if (other) {
      setHeld(other);
      setAmount(other.amountInput);
      setReason(other.reason);
      setError(UNKNOWN_OUTCOME);
      return;
    }
    if (!held) {
      const problem = amountProblem(amount, refundable, currency);
      if (problem) return setError(problem);
      if (reason.trim().length < 3)
        return setError('Give a short reason for the refund (at least 3 characters).');
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const path = gateway ? `/payments/${payment.id}/refund` : `/finance/payments/${payment.id}/refund`;
    const attempt: HeldRefund = held ?? {
      key: '',
      amountInput: amount,
      amount: centsToMajor(parseMajorToCents(amount)!),
      reason: reason.trim(),
      expectedRefundedCents: Number(payment.refundedCents ?? 0),
      owner,
    };
    const body = { amount: attempt.amount, reason: attempt.reason };
    // The same refund again inside the attempt window is the same attempt, whatever the balance now says.
    attempt.key ||= idempotencyKeyFor('POST', path, body)!;
    attempt.at ??= Date.now();
    // Written before sending, so even a closed tab cannot lose the key of a refund that went through.
    holdRefund(payment.id, attempt);
    try {
      const send = { id: payment.id, ...body, expectedRefundedCents: attempt.expectedRefundedCents, idempotencyKey: attempt.key };
      const result = await (gateway ? gatewayRefund.mutateAsync(send) : manualRefund.mutateAsync(send));
      releaseRefund(payment.id);
      // A repeat gets the first answer back: say that nothing new happened.
      if (result?.replayed) toast.info('This refund had already gone through. No second refund was made.');
      else toast.success(gateway ? `Refund sent through ${payment.gateway}` : 'Refund recorded');
      onDone();
      onClose();
    } catch (e) {
      if (writeOutcomeUnknown(e) || (held && !writeRefusedByHandler(e))) {
        setHeld(attempt);
        setError(UNKNOWN_OUTCOME);
        onDone();
        return;
      }
      releaseRefund(payment.id);
      setHeld(null);
      setError(refundProblem(e));
      // This dialog's balance is out of date: the list reloads, and reopening starts from the real figure.
      if (refundNeedsReload(e)) {
        toast.info(refundProblem(e));
        onDone();
        onClose();
      } else if (held) {
        // The unanswered attempt is settled now: show what the payment says.
        onDone();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  /** Deliberately abandons the unanswered attempt, once the payment shows it did not happen. */
  const startOver = () => {
    releaseRefund(payment.id);
    setHeld(null);
    setError(null);
    setAmount(centsToInput(refundable));
    setReason('');
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title="Refund payment"
      description={
        gateway
          ? `The money goes back through ${payment.gateway} to the card that paid.`
          : 'Records money you returned outside the system (cash or bank transfer).'
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-gray-700">
          Refundable: <span className="font-semibold">{formatAmount(refundable, currency)}</span> of{' '}
          {formatAmount(payment.capturedCents ?? payment.amountCents, currency)}
        </p>
        <label className="block space-y-1 text-sm font-medium text-gray-700">
          <span>Amount ({currency})</span>
          <Input
            inputMode="decimal"
            value={amount}
            disabled={outcomeUnknown}
            onChange={(e) => setAmount(e.target.value)}
            aria-invalid={!!error}
          />
        </label>
        <label className="block space-y-1 text-sm font-medium text-gray-700">
          <span>Reason</span>
          <Input
            value={reason}
            disabled={outcomeUnknown}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Duplicate charge"
          />
        </label>
        {error && <Alert title={outcomeUnknown ? 'Refund not confirmed' : 'Refund not completed'}>{error}</Alert>}
        <div className="flex justify-end gap-2">
          {outcomeUnknown && (
            <Button variant="secondary" disabled={busy} onClick={startOver} title="Only if the payment shows this refund did not happen">
              Start a new refund
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            {outcomeUnknown ? 'Try again' : 'Refund'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
