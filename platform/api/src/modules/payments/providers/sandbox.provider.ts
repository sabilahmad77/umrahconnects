import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import {
  CancelResult,
  CaptureResult,
  CreateIntentInput,
  IntentResult,
  PaymentProvider,
  ProviderRefund,
  RefundResult,
  WebhookVerification,
} from './payment-provider';

/**
 * A complete, self-contained gateway for development and tests.
 *
 * It behaves like a real provider — intents, two-step confirmation, refunds,
 * HMAC-signed webhooks — without any external account, so the whole payment
 * path is exercisable before anyone supplies live credentials. Outcomes are
 * driven by an explicit `scenario` so failures can be tested deterministically
 * instead of hoping for one.
 *
 * It is never registered in production (see PaymentsService): it settles
 * without moving money.
 */
export class SandboxProvider implements PaymentProvider {
  readonly name = 'sandbox';

  constructor(private readonly webhookSecret: string) {}

  isConfigured() {
    return true;
  }

  missingConfig(): string[] {
    return [];
  }

  private ref(prefix: string) {
    return `${prefix}_${randomBytes(10).toString('hex')}`;
  }

  async createIntent(input: CreateIntentInput): Promise<IntentResult> {
    const providerRef = this.ref('sbx_pi');
    if (input.scenario === 'decline_at_intent') {
      return {
        providerRef,
        status: 'FAILED',
        raw: { scenario: input.scenario, reason: 'card_declined' },
      };
    }
    return {
      providerRef,
      status: 'REQUIRES_CONFIRMATION',
      clientSecret: `${providerRef}_secret_${randomBytes(6).toString('hex')}`,
      raw: {
        amountCents: input.amountCents.toString(),
        currency: input.currency,
        reference: input.reference,
        scenario: input.scenario ?? 'succeed',
      },
    };
  }

  async confirm(providerRef: string, scenario?: string): Promise<CaptureResult> {
    if (scenario === 'decline_at_capture') {
      return {
        providerRef,
        status: 'FAILED',
        providerStatus: 'declined',
        failureReason: 'insufficient_funds',
        raw: { scenario },
      };
    }
    return {
      providerRef,
      status: 'CAPTURED',
      providerStatus: 'captured',
      raw: { scenario: scenario ?? 'succeed' },
    };
  }

  /** A sandbox intent holds no state outside our database, so there is nothing to refuse. */
  async cancel(): Promise<CancelResult> {
    return { cancelled: true };
  }

  /**
   * Refunds made in this process, by payment. Like a real provider, a repeated reference is
   * the same refund, and the refunds on a payment can be listed. (Process memory: a restart
   * forgets them, which is acceptable for a test provider.)
   */
  private readonly refunds = new Map<string, ProviderRefund[]>();

  async refund(providerRef: string, amountCents: bigint, reference?: string): Promise<RefundResult> {
    const made = this.refunds.get(providerRef) ?? [];
    const repeat = reference ? made.find((r) => r.reference === reference) : undefined;
    const refund = repeat ?? {
      providerRef: this.ref('sbx_re'),
      amountCents,
      status: 'succeeded',
      reference,
    };
    if (!repeat) this.refunds.set(providerRef, [...made, refund]);
    return {
      providerRef: refund.providerRef,
      refundedCents: refund.amountCents,
      raw: { original: providerRef, amountCents: refund.amountCents.toString(), reference },
    };
  }

  async listRefunds(providerRef: string): Promise<ProviderRefund[]> {
    return [...(this.refunds.get(providerRef) ?? [])];
  }

  /** The sandbox keeps no customer records, so there is nothing to redact. */
  async redactCustomer(): Promise<void> {}

  private static cents(v: unknown): bigint | undefined {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
    if (typeof v === 'string' && /^\d{1,15}$/.test(v)) return BigInt(v);
    return undefined;
  }

  /** Signature format: sha256=<hex hmac of the raw body>. */
  sign(rawBody: string) {
    return `sha256=${createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex')}`;
  }

  verifyWebhook(rawBody: string, signature: string | undefined): WebhookVerification {
    let parsed: any = {};
    try {
      parsed = JSON.parse(rawBody || '{}');
    } catch {
      return { valid: false, reason: 'body is not valid JSON', eventId: '', type: '', raw: {} };
    }
    const base = {
      eventId: String(parsed.id ?? ''),
      type: String(parsed.type ?? ''),
      providerRef: parsed.data?.providerRef ? String(parsed.data.providerRef) : undefined,
      amountCents: SandboxProvider.cents(parsed.data?.amountCents),
      refundRef: parsed.data?.refundRef ? String(parsed.data.refundRef) : undefined,
      failureReason: parsed.data?.failureReason ? String(parsed.data.failureReason) : undefined,
      raw: parsed,
    };
    if (!signature) return { valid: false, reason: 'missing signature header', ...base };

    const expected = Buffer.from(this.sign(rawBody));
    const got = Buffer.from(signature);
    // Length check first: timingSafeEqual throws on a length mismatch.
    const valid = expected.length === got.length && timingSafeEqual(expected, got);
    if (!valid) return { valid: false, reason: 'signature mismatch', ...base };
    if (!base.eventId) return { valid: false, reason: 'event id missing', ...base };
    return { valid: true, ...base };
  }
}
