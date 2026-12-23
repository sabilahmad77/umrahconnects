/**
 * Which money actions to offer, mirroring what apps/web and PaymentsService accept.
 * The app never takes a payment and never decides one happened: it opens the web page
 * that does, then shows only what the server reports afterwards.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
import { plainAmount } from './numbers.ts';

export interface ListingBookingLike {
  status?: string;
  paymentStatus?: string;
  totalAmountCents?: number;
  /** Received, net of refunds and lost disputes; absent from an older server. */
  paidCents?: number;
  refundedCents?: number;
  /** Taken but not counted; waiting for the provider's refund. */
  heldCents?: number;
}

/** Refunded money lowered the price, so it is not owed again. */
const listingBookingSettled = (b: ListingBookingLike) =>
  b.paymentStatus === 'PAID' ||
  (b.paymentStatus === 'PARTIAL' && b.paidCents !== undefined && Number(b.paidCents) + Number(b.refundedCents ?? 0) >= Number(b.totalAmountCents ?? Infinity));

/** The payment badge: "PARTIAL" would be wrong for money that is held or was given back. */
export function listingBookingPaymentLabel(b: ListingBookingLike): string {
  if (Number(b.heldCents ?? 0) > 0) return 'REFUND PENDING';
  if (b.paymentStatus === 'PARTIAL' && Number(b.refundedCents ?? 0) > 0 && listingBookingSettled(b)) return 'PARTLY REFUNDED';
  return String(b.paymentStatus);
}

/** A traveler's marketplace booking that still takes money (createCheckout's own refusals). */
export function canPayListingBooking(b: ListingBookingLike): boolean {
  return !listingBookingSettled(b) && !Number(b.heldCents ?? 0) && !['CANCELLED', 'REFUNDED', 'COMPLETED'].includes(String(b.status));
}

/** The server lets a customer cancel only a pending booking with no payment recorded or in progress. */
export function customerMayCancel(b: ListingBookingLike): boolean {
  return b.status === 'PENDING' && b.paymentStatus === 'UNPAID' && !Number(b.heldCents ?? 0);
}

/** The server takes a rating only for the customer's own completed booking. */
export function mayRateSeller(b: ListingBookingLike & { listing?: { vendorId?: string } | null }): boolean {
  return b.status === 'COMPLETED' && !!b.listing?.vendorId;
}

export interface SellerLike {
  name?: string | null;
  /** The name the platform approved; the seller chooses `name` itself. */
  organizationName?: string | null;
  rating?: number | string | null;
  ratingCount?: number | null;
}

/** The approved organization, when it says something the seller name does not. */
export function sellerOrganization(v?: SellerLike | null): string | null {
  const organization = v?.organizationName?.trim();
  return organization && organization.toLowerCase() !== v?.name?.trim().toLowerCase() ? organization : null;
}

/** "Seller (Organization)", or just the seller where both are the same. */
export function sellerLabel(v?: SellerLike | null): string {
  const organization = sellerOrganization(v);
  return `${v?.name?.trim() ?? ''}${organization ? ` (${organization})` : ''}`;
}

/** The seller's average, or null while nobody has rated a completed booking. */
export function sellerScore(v?: SellerLike | null): number | null {
  const score = Number(v?.rating);
  return Number(v?.ratingCount) > 0 && Number.isFinite(score) && score > 0 ? score : null;
}

/**
 * A provider's moves on a booking of its own listing (BOOKING_TRANSITIONS in the marketplace
 * service). PAID and REFUNDED are never offered: they follow the payments module.
 */
export function providerBookingMoves(status: unknown): ('CONFIRMED' | 'COMPLETED' | 'CANCELLED')[] {
  if (status === 'PENDING') return ['CONFIRMED', 'CANCELLED'];
  if (status === 'CONFIRMED') return ['COMPLETED', 'CANCELLED'];
  if (status === 'PAID') return ['COMPLETED'];
  return [];
}

export interface InvoiceLike {
  status?: string;
  totalCents?: number | string | null;
  paidCents?: number | string | null;
}

const PAYABLE_INVOICE = ['ISSUED', 'SENT', 'PARTIALLY_PAID', 'OVERDUE'];

/** Null when the server's figures are unusable: an unknown balance is not a zero one. */
export function outstandingCents(total: unknown, paid: unknown): number | null {
  if (total === null || total === undefined || paid === null || paid === undefined) return null;
  const t = Number(total);
  const p = Number(paid);
  return Number.isFinite(t) && Number.isFinite(p) ? Math.max(0, t - p) : null;
}

/** What the customer still owes: nothing on a void or cancelled invoice, as on the website. */
export function invoiceBalanceCents(inv: { status?: string | null; totalCents?: unknown; paidCents?: unknown }): number | null {
  return ['VOID', 'CANCELLED'].includes(String(inv.status)) ? 0 : outstandingCents(inv.totalCents, inv.paidCents);
}

export function canPayInvoice(inv: InvoiceLike): boolean {
  return PAYABLE_INVOICE.includes(String(inv.status)) && (outstandingCents(inv.totalCents, inv.paidCents) ?? 0) > 0;
}

export interface OperatorBookingLike {
  id: string;
  status?: string;
  totalAmountCents?: number | string | null;
  paidAmountCents?: number | string | null;
}

/** An organization's booking is paid through its invoice, once it has a balance and is not closed. */
export function bookingHasBalance(b: OperatorBookingLike): boolean {
  return !['CANCELLED', 'REFUNDED'].includes(String(b.status)) && (outstandingCents(b.totalAmountCents, b.paidAmountCents) ?? 0) > 0;
}

/** Web pages that take the payment (apps/web/app/(dashboard)/...). */
export const webPages = {
  myBookings: (web: string) => `${web}/my-bookings`,
  invoice: (web: string, id: string) => `${web}/finance/invoices/${encodeURIComponent(id)}`,
  booking: (web: string, id: string) => `${web}/bookings/${encodeURIComponent(id)}`,
};

/** A booking's first invoice that can take money opens directly; otherwise the booking page, which explains its invoice. */
export function bookingPayUrl(web: string, booking: OperatorBookingLike, invoices: (InvoiceLike & { id: string })[]): string {
  const payable = invoices.find(canPayInvoice);
  return payable ? webPages.invoice(web, payable.id) : webPages.booking(web, booking.id);
}

/** `SAR 1,250` from minor units, with cents only when there are any; a dash when unknown. */
export function formatMoney(cents: unknown, currency?: string | null): string {
  const value = Number(cents);
  if (cents === null || cents === undefined || !Number.isFinite(value)) return '—';
  const major = value / 100;
  const text = major.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(major) ? 0 : 2, maximumFractionDigits: 2 });
  return `${(currency || 'SAR').toUpperCase()} ${text}`;
}

type CurrencyTotals = { currency: string; collectedCents: number; outstandingCents: number; draftCents?: number };

/**
 * One line for each currency beside the leading one, whose amounts have the large figures.
 * Currencies are named apart, never added together.
 */
export function otherCurrencyLines(others?: CurrencyTotals[] | null): string[] {
  return (others ?? []).map((c) =>
    [
      c.collectedCents > 0 ? `${formatMoney(c.collectedCents, c.currency)} collected` : null,
      c.outstandingCents > 0 ? `${formatMoney(c.outstandingCents, c.currency)} outstanding` : null,
      Number(c.draftCents) > 0 ? `${formatMoney(c.draftCents, c.currency)} in drafts` : null,
    ].filter(Boolean).join(', '),
  ).filter(Boolean);
}

/** The status to show for an invoice: overdue from the day after it was due, whether or not anyone marked it. */
export const invoiceStatus = (invoice: { status?: string | null; isOverdue?: boolean }): string =>
  invoice.isOverdue ? 'OVERDUE' : (invoice.status ?? '');

/** An invoice's state in the traveler's words, as on the website. */
export function travelerInvoiceStatus(inv: { status?: string | null; isOverdue?: boolean }): { label: string; tone: 'red' | 'green' | 'yellow' } {
  if (inv.isOverdue) return { label: 'Overdue', tone: 'red' };
  if (inv.status === 'PAID') return { label: 'Paid', tone: 'green' };
  if (inv.status === 'PARTIALLY_PAID') return { label: 'Partly paid', tone: 'yellow' };
  return { label: 'To pay', tone: 'yellow' };
}

/** A positive amount in major units, as minor units; null when it is not one. */
export function toCents(input: string): number | null {
  const text = plainAmount(input);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/** A one-line draft invoice. The server totals `subtotalCents` and never adds up the lines, so both are sent. */
export function draftInvoiceBody(clientName: string, description: string, amountCents: number) {
  return {
    clientName: clientName.trim(),
    currency: 'SAR',
    subtotalCents: amountCents,
    lineItems: [{ description: description.trim() || 'Service', quantity: 1, unitPriceCents: amountCents }],
  };
}

/** An invoice line's amount in cents, whichever of the API's accepted line shapes it was saved in. Null when unknown. */
export function lineTotalCents(line: any): number | null {
  const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const total = num(line?.totalCents) ?? (num(line?.total) === null ? null : Math.round(Number(line.total) * 100));
  if (total !== null) return total;
  const unit = num(line?.unitPriceCents) ?? (num(line?.unitPrice) === null ? null : Number(line.unitPrice) * 100);
  return unit === null ? null : Math.round(unit * (num(line?.qty) ?? num(line?.quantity) ?? 1));
}

/** A budget with one end left open says so, instead of showing a dash for it. */
export function budgetText(min: number | string | null | undefined, max: number | string | null | undefined, currency?: string | null): string {
  if (min == null && max == null) return '—';
  if (min == null) return `Up to ${formatMoney(max, currency)}`;
  if (max == null) return `From ${formatMoney(min, currency)}`;
  return `${formatMoney(min, currency)} – ${formatMoney(max, currency)}`;
}
