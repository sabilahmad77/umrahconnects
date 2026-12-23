/**
 * Marketplace listing rules, matching the server (`listing-rules.ts`, `CreateListingDto`) and the website.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
import { plainAmount } from './numbers.ts';
import { formatMoney, toCents } from './payments.ts';

export const LISTING_CATEGORIES: Readonly<Record<string, string>> = {
  hotel_room: 'Hotel room', transport_service: 'Transport', visa_service: 'Visa service',
  guide_service: 'Guide', catering: 'Catering', other: 'Package / other',
};
export const PRICING_MODELS: Readonly<Record<string, string>> = {
  PER_PERSON: 'per person', PER_GROUP: 'per group', PER_NIGHT: 'per night', PER_TRIP: 'per trip', FLAT: 'flat price',
};
export const LISTING_CURRENCIES = ['SAR', 'USD', 'EUR', 'GBP', 'AED', 'IDR', 'PKR', 'MYR', 'INR', 'TRY'] as const;
export const LISTING_STATUS: Readonly<Record<string, string>> = { DRAFT: 'Draft', PUBLISHED: 'Published', PAUSED: 'Unpublished', ARCHIVED: 'Archived' };
export const MAX_LISTING_IMAGES = 12;

interface ListingLike {
  name?: string | null; type?: string | null; status?: string | null; moderationStatus?: string | null;
  priceCents?: number | string | null; currency?: string | null; pricingModel?: string | null;
  city?: string | null; description?: string | null; imageUrls?: string[] | null; attributes?: Record<string, unknown> | null;
}

/** The status changes a seller may make. A listing the platform took down is not the seller's to restore. */
export function listingMoves(l: Pick<ListingLike, 'status' | 'moderationStatus'>): { to: string; label: string }[] {
  if (l.moderationStatus === 'TAKEN_DOWN') return [];
  const moves: Record<string, string[]> = { DRAFT: ['PUBLISHED', 'ARCHIVED'], PUBLISHED: ['PAUSED', 'ARCHIVED'], PAUSED: ['PUBLISHED', 'DRAFT', 'ARCHIVED'], ARCHIVED: ['DRAFT'] };
  const label: Record<string, string> = { PUBLISHED: 'Publish', PAUSED: 'Unpublish', DRAFT: 'Move to drafts', ARCHIVED: 'Archive' };
  return (moves[l.status ?? ''] ?? []).map((to) => ({ to, label: label[to] }));
}

export function listingPrice(l: Pick<ListingLike, 'priceCents' | 'currency' | 'pricingModel'>): string {
  if (!(Number(l.priceCents) > 0)) return 'Price on request';
  return [formatMoney(l.priceCents, l.currency), PRICING_MODELS[l.pricingModel ?? '']].filter(Boolean).join(' ');
}

/** The server totals only these two; any other price needs an inquiry first. */
export function bookingTotalCents(l: Pick<ListingLike, 'priceCents' | 'pricingModel'>, people: number): number | null {
  const price = Number(l.priceCents);
  if (!(price > 0) || !Number.isInteger(people) || people < 1) return null;
  if (l.pricingModel === 'PER_PERSON') return price * people;
  return l.pricingModel === 'PER_GROUP' ? price : null;
}
export const isBookable = (l: Pick<ListingLike, 'priceCents' | 'pricingModel'>) => bookingTotalCents(l, 1) !== null;

export interface DetailField { key: string; label: string; kind: 'text' | 'number' | 'list'; options?: readonly string[]; multiple?: boolean }
/** The details each category asks for. */
export const DETAIL_FIELDS: Readonly<Record<string, readonly DetailField[]>> = {
  hotel_room: [
    { key: 'roomType', label: 'Room type', kind: 'text', options: ['single', 'double', 'triple', 'quad', 'suite'] },
    { key: 'starRating', label: 'Hotel stars', kind: 'number', options: ['3', '4', '5'] },
    { key: 'distanceToHaram', label: 'Distance to Haram (m)', kind: 'number' },
  ],
  transport_service: [
    { key: 'vehicleType', label: 'Vehicle', kind: 'text', options: ['coach', 'van', 'sedan', 'suv'] },
    { key: 'seats', label: 'Seats', kind: 'number' },
    { key: 'routeFrom', label: 'From', kind: 'text' },
    { key: 'routeTo', label: 'To', kind: 'text' },
  ],
  visa_service: [
    { key: 'visaType', label: 'Visa type', kind: 'text', options: ['UMRAH', 'HAJJ', 'VISIT'] },
    { key: 'processingDays', label: 'Processing time (days)', kind: 'number' },
  ],
  guide_service: [{ key: 'languages', label: 'Languages, separated by commas', kind: 'list' }],
  catering: [{ key: 'mealsPerDay', label: 'Meals per day', kind: 'number' }],
  other: [
    { key: 'durationDays', label: 'Duration (days)', kind: 'number' },
    { key: 'includes', label: 'Includes', kind: 'list', options: ['hotel', 'transport', 'visa', 'meals'], multiple: true },
  ],
};

/** What a listing form holds: text as typed. */
export interface ListingDraft {
  title: string; category: string; price: string; currency: string; pricingModel: string;
  city: string; capacity: string; description: string; details: Record<string, string>; images: string[];
}

const text = (v: unknown) => (v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : String(v));

export function listingDraft(l?: ListingLike | null): ListingDraft {
  const a = l?.attributes ?? {};
  const cents = Number(l?.priceCents ?? 0);
  const keys = Object.values(DETAIL_FIELDS).flat().map((f) => f.key);
  return {
    title: text(l?.name),
    category: l?.type && l.type in LISTING_CATEGORIES ? l.type : 'hotel_room',
    price: cents > 0 ? (cents / 100).toFixed(cents % 100 ? 2 : 0) : '',
    currency: l?.currency || 'SAR',
    pricingModel: l?.pricingModel || 'PER_PERSON',
    city: text(l?.city ?? a.city),
    capacity: text(a.maxCapacity),
    description: text(l?.description),
    details: Object.fromEntries(keys.map((k) => [k, text(k === 'seats' ? a.seats ?? a.seatCapacity : a[k])])),
    images: l?.imageUrls ?? [],
  };
}

export const splitList = (value: string) => value.split(',').map((x) => x.trim()).filter(Boolean);

/** The request body, or what has to be corrected first. */
export function listingBody(d: ListingDraft): { problem: string } | { body: Record<string, unknown> } {
  if (!d.title.trim()) return { problem: 'Enter a title.' };
  if (d.price.trim() && Number(plainAmount(d.price)) === 0) return { problem: 'Enter a price above zero, or leave it empty to show "Price on request".' };
  const priceCents = d.price.trim() ? toCents(d.price) : 0;
  if (priceCents === null) return { problem: 'Enter the price as a number with at most two decimals, such as 1250.50.' };
  const capacity = d.capacity.trim() ? Number(d.capacity) : undefined;
  if (capacity !== undefined && (!Number.isInteger(capacity) || capacity < 1)) return { problem: 'Capacity must be a whole number of at least 1.' };
  const attributes: Record<string, unknown> = {};
  for (const f of DETAIL_FIELDS[d.category] ?? []) {
    const value = (d.details[f.key] ?? '').trim();
    if (!value) continue;
    if (f.kind === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) return { problem: `${f.label}: enter a number.` };
      attributes[f.key] = n;
    } else attributes[f.key] = f.kind === 'list' ? splitList(value) : value;
  }
  return {
    body: {
      title: d.title.trim(), category: d.category, priceCents, currency: d.currency, pricingModel: d.pricingModel, city: d.city.trim(),
      ...(capacity !== undefined ? { maxCapacity: capacity } : {}),
      description: d.description.trim(), attributes, imageUrls: d.images,
    },
  };
}

/** The category details as label and value, leaving out bookkeeping fields. */
export function listingFacts(l: ListingLike): { label: string; value: string }[] {
  const labels = new Map(Object.values(DETAIL_FIELDS).flat().map((f) => [f.key, f.label.replace(/, separated by commas$/, '')]));
  return Object.entries(l.attributes ?? {})
    .filter(([k, v]) => !['city', 'source', 'requestId', 'offerId'].includes(k) && v !== null && (typeof v !== 'object' || Array.isArray(v)))
    .map(([k, v]) => ({
      label: labels.get(k) ?? (k === 'maxCapacity' ? 'Largest party' : k === 'distanceToHaramMeters' ? 'Distance to Haram (m)' : k.replace(/([A-Z])/g, (c) => ` ${c.toLowerCase()}`).replace(/^./, (c) => c.toUpperCase())),
      value: v === true ? 'Yes' : v === false ? 'No' : text(v),
    }));
}

/** Quote states: what the requester may do, and whether the seller may still price it. */
export function quoteActions(q: { status?: string; validUntil?: string | null }, now = Date.now()) {
  const open = q.status === 'PENDING' || q.status === 'OFFERED';
  const expired = q.status === 'OFFERED' && !!q.validUntil && new Date(q.validUntil).getTime() < now;
  return { accept: q.status === 'OFFERED' && !expired, decline: open ? (q.status === 'PENDING' ? 'Withdraw' : 'Decline') : null, price: open, expired };
}
