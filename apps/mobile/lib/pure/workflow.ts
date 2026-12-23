/**
 * What to offer on visa applications, service requests and marketplace requests.
 * Offers only: the server decides, and its refusal is shown as it stands.
 * Mirrors apps/web visa-detail, visa-request-detail and request-detail.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
import { dayField, dayRange, saudiToday } from './dates.ts';
import { formatMoney } from './payments.ts';

export interface VisaCaps {
  canSubmit: boolean;
  canManage: boolean;
}

export type VisaStep =
  | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'UNDER_REVIEW' | 'DOCUMENTS_COLLECTING' | 'NOT_STARTED' | 'EXPIRED' | 'CANCELLED';

const STEP_ORDER: readonly { step: VisaStep; needs: keyof VisaCaps }[] = [
  { step: 'SUBMITTED', needs: 'canSubmit' },
  { step: 'APPROVED', needs: 'canManage' },
  { step: 'REJECTED', needs: 'canManage' },
  { step: 'UNDER_REVIEW', needs: 'canSubmit' },
  { step: 'DOCUMENTS_COLLECTING', needs: 'canSubmit' },
  { step: 'NOT_STARTED', needs: 'canSubmit' },
  { step: 'EXPIRED', needs: 'canSubmit' },
  { step: 'CANCELLED', needs: 'canSubmit' },
];

/** The moves the server allows (`allowedTransitions`) that this account may make. A visa still valid today is not offered as expired. */
export function visaNextSteps(allowed: unknown, caps: VisaCaps, validUntil?: string | null, today = saudiToday()): VisaStep[] {
  const moves = Array.isArray(allowed) ? allowed : [];
  const valid = !!validUntil && dayField(validUntil) >= today;
  return STEP_ORDER.filter(({ step, needs }) => moves.includes(step) && caps[needs] && !(step === 'EXPIRED' && valid)).map(({ step }) => step);
}

/** A decision the server would accept, but this account may not make. */
export function visaDecisionWaiting(allowed: unknown, caps: VisaCaps): boolean {
  const moves = Array.isArray(allowed) ? allowed : [];
  return (moves.includes('APPROVED') || moves.includes('REJECTED')) && !caps.canManage;
}

export const TICKET_WORKFLOW_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'] as const;
export const TICKET_STATUSES = [...TICKET_WORKFLOW_STATUSES, 'ESCALATED', 'RESOLVED', 'CLOSED'] as const;
export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export const TICKET_CATEGORIES = [
  'NEW_APPLICATION', 'DOCUMENT_ISSUE', 'STATUS_INQUIRY', 'URGENT_PROCESSING',
  'APPOINTMENT', 'CORRECTION', 'REFUND', 'CANCELLATION', 'OTHER',
] as const;

/** The service request actions for this ticket and account. */
export function ticketActions(status: unknown, caps: VisaCaps) {
  const terminal = status === 'RESOLVED' || status === 'CLOSED';
  const closed = status === 'CLOSED';
  return {
    moves: caps.canSubmit && !terminal ? TICKET_WORKFLOW_STATUSES.filter((s) => s !== status) : [],
    escalate: caps.canManage && !terminal && status !== 'ESCALATED',
    resolve: caps.canSubmit && !terminal,
    close: caps.canManage && !closed,
    reopen: caps.canManage && terminal,
    note: caps.canSubmit && !closed,
    assign: caps.canManage && !closed,
  };
}

const ACCEPTING_OFFERS = ['OPEN', 'IN_NEGOTIATION'];

export interface MarketplaceRequestLike {
  status?: string;
  serviceType?: string;
  travelerId?: string;
  tenantId?: string;
  requirements?: { _conversion?: unknown } | null;
}

/** A marketplace request, as seen by the signed-in user. */
export function requestActions(r: MarketplaceRequestLike, viewer: { id?: string | null; tenantId?: string | null; canManageListings: boolean; canScheduleTrips?: boolean }, now = Date.now()) {
  const accepting = ACCEPTING_OFFERS.includes(String(r.status));
  const isOwner = !!viewer.id && r.travelerId === viewer.id;
  const converted = !!r.requirements?._conversion;
  /** The server refuses both answers to an offer past its date. */
  const offerExpired = (offer: { status?: string; validUntil?: string | null }) =>
    offer.status === 'PENDING' && !!offer.validUntil && new Date(offer.validUntil).getTime() < now;
  return {
    isOwner,
    accepting,
    offerExpired,
    close: isOwner && accepting,
    makeOffer: viewer.canManageListings && accepting && !isOwner && r.tenantId !== viewer.tenantId,
    decideOffer: (offer: { status?: string; validUntil?: string | null }) => isOwner && accepting && offer.status === 'PENDING' && !offerExpired(offer),
    convertOffer: (offer: { status?: string }) => isOwner && !converted && r.serviceType !== 'TRANSPORT' && offer.status === 'ACCEPTED',
    // A transport offer is scheduled by the provider who made it, because only they know their vehicles.
    scheduleOffer: (offer: { status?: string; providerId?: string | null }) =>
      !!viewer.canScheduleTrips && !converted && r.serviceType === 'TRANSPORT' && offer.status === 'ACCEPTED' && !!viewer.id && offer.providerId === viewer.id,
  };
}

/** What the traveler agrees to when accepting an offer: who sells it, for how much and for which dates. */
export function acceptOfferSummary(
  offer: { title?: string | null; priceCents?: number | null; currency?: string | null; seller?: { name?: string | null } | null },
  request: { currency?: string | null; serviceType?: string | null; dateFrom?: string | null; dateTo?: string | null },
): string {
  return [
    offer.title,
    `Seller: ${offer.seller?.name || 'not named'}`,
    `Price: ${formatMoney(offer.priceCents, offer.currency ?? request.currency)}`,
    `Dates: ${dayRange(request.dateFrom, request.dateTo) || 'not set'}`,
    `\nThe other offers on this request are declined. ${request.serviceType === 'TRANSPORT' ? 'The seller then schedules your trip.' : 'You can then create the booking here.'}`,
  ].filter(Boolean).join('\n');
}

/** Where the booking made from an accepted offer is found, for the side that is looking; null when it has no screen for them. */
export function conversionLink(conversion: { kind?: string; resultId?: string } | null | undefined, isOwner: boolean): { label: string; route: string } | null {
  if (conversion?.kind === 'LISTING_BOOKING') return isOwner ? { label: 'Open My bookings', route: '/my-bookings' } : { label: 'Open bookings received', route: '/received-bookings' };
  if (conversion?.kind === 'VISA_APPLICATION' && !isOwner && conversion.resultId) return { label: 'Open the visa application', route: `/visa/${conversion.resultId}` };
  if (conversion?.kind === 'TRANSPORT_ASSIGNMENT' && !isOwner) return { label: 'Open trips', route: '/trips' };
  return null;
}

/**
 * Notification links are web paths. Returns the screen in this app that shows the same
 * thing, or null when it has none, in which case the notification simply is not a link.
 */
export function appRouteForLink(link: unknown): string | null {
  if (typeof link !== 'string' || !link.startsWith('/')) return null;
  const [rawPath, query = ''] = link.split('?');
  const path = rawPath.replace(/\/+$/, '');
  /** Keeps the one parameter that names what to open, such as the conversation of a message. */
  const withId = (route: string, param: string) => {
    const value = new RegExp(`(?:^|&)${param}=([A-Za-z0-9-]+)(?:&|$)`).exec(query)?.[1];
    return value ? `${route}?${param}=${value}` : route;
  };
  const id = '([A-Za-z0-9-]+)';
  const table: [RegExp, (m: RegExpExecArray) => string][] = [
    [new RegExp(`^/compliance/${id}$`), (m) => `/visa/${m[1]}`],
    [new RegExp(`^/visa-requests/${id}$`), (m) => `/visa-request/${m[1]}`],
    [new RegExp(`^/bookings/${id}$`), (m) => `/booking/${m[1]}`],
    [new RegExp(`^/pilgrims/${id}$`), (m) => `/pilgrim/${m[1]}`],
    [new RegExp(`^/requests/${id}$`), (m) => `/request/${m[1]}`],
    [new RegExp(`^/marketplace/${id}$`), (m) => `/listing/${m[1]}`],
    [new RegExp(`^/finance/invoices/${id}$`), (m) => `/invoice/${m[1]}`],
    [/^\/finance(-payments)?$/, () => '/(tabs)/finance'],
    [/^\/messages$/, () => withId('/messages', 'c')],
    [/^\/social$/, () => withId('/social', 'post')],
    [new RegExp(`^(?:/social)?/groups/${id}$`), (m) => `/group/${m[1]}`],
    [/^\/connections$/, () => '/connections'],
    [/^\/hotel-bookings$/, () => '/hotel-bookings'],
    [/^\/transport\/(assignments|bookings)$/, () => '/trips'],
    [/^\/my-bookings$/, () => '/my-bookings'],
    [/^\/travel-plan$/, () => '/my-trips'],
    [new RegExp(`^/travel-plan/invoices/${id}$`), (m) => `/my-invoice/${m[1]}`],
    [/^\/settings$/, () => '/settings'],
  ];
  // The website keeps quotes in a tab of the marketplace; the app beside the seller's listings.
  if (path === '/marketplace' && /(?:^|&)tab=quotes(?:&|$)/.test(query)) {
    return `/my-listings?tab=${/(?:^|&)side=requested(?:&|$)/.test(query) ? 'requested' : 'received'}`;
  }
  // A reminder opens the records that expire soon. A driver has no screen of their own here.
  if (/(?:^|&)expiring=1(?:&|$)/.test(query)) {
    if (path === '/pilgrims') return '/(tabs)/pilgrims?expiring=1';
    if (path === '/compliance') return '/compliance?expiring=1';
  }
  if (/^\/transport\/drivers(\/[A-Za-z0-9-]+)?$/.test(path)) return '/transport?tab=drivers&expiring=1';
  for (const [re, to] of table) {
    const m = re.exec(path);
    if (m) return to(m);
  }
  return null;
}

/** Offsets into a paged list: another page exists while fewer rows than `total` have loaded. */
export function nextPageOf(pages: readonly { items?: unknown[]; total?: number }[]): number | undefined {
  const last = pages[pages.length - 1];
  if (!last || typeof last.total !== 'number') return undefined;
  const loaded = pages.reduce((sum, p) => sum + (p.items?.length ?? 0), 0);
  // An empty page means the server has no more, whatever `total` said.
  return loaded < last.total && (last.items?.length ?? 0) > 0 ? pages.length + 1 : undefined;
}
