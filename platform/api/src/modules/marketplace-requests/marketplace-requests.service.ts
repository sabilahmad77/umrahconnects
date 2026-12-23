import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OfferStatus, Prisma, RequestServiceType, RequestStatus } from '@prisma/client';
import { displayName } from '../pilgrims/account-links/link-rules';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemScoped } from '../../prisma/db-context';
import { formatMoney } from '../../common/display';
import { NotificationsService } from '../notifications/notifications.service';
import { RbacService } from '../rbac/rbac.service';
import { ReferenceNumberService } from '../references/reference-number.service';
import { COMMUNITY_TENANT_SLUG } from '../rbac/catalog';
import { findOwned } from '../../common/tenant-scope';
import type { Principal } from '../auth/principal';
import { assertNotPlatformAccount, listingCapacity, PUBLIC_LISTING } from '../marketplace/listing-rules';
import { MAX_PARTY_SIZE } from '../marketplace/dto/marketplace.dto';
import { checkTrip, recountSeats, withoutUntrackedPayment } from '../transport/transport-workflow';
import { contactSharingOn } from './contact-sharing';
import { AcceptOfferDto, ConvertOfferDto, CreateMarketplaceRequestDto, CreateOfferDto } from './dto/marketplace-requests.dto';

/** Request states in which providers may browse and make offers. */
const ACCEPTING_OFFERS: RequestStatus[] = ['OPEN', 'IN_NEGOTIATION'];

/** Provider organization type → the service type it serves (operators see every type). */
const SERVICE_TYPE_BY_TENANT_TYPE: Record<string, RequestServiceType> = {
  VENDOR_HOTEL: 'HOTEL',
  VENDOR_TRANSPORT: 'TRANSPORT',
  VENDOR_VISA: 'VISA',
  VENDOR_GUIDE: 'GUIDE',
  VENDOR_CATERING: 'CATERING',
};

/** Key inside `requirements` that records a completed conversion (guards against double conversion). */
const CONVERSION_KEY = '_conversion';

const asObject = (v: unknown): Record<string, any> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {};

function parseEnum<T extends string>(values: Record<string, T>, v: string | undefined, label: string): T | undefined {
  if (v === undefined || v === '') return undefined;
  const up = String(v).toUpperCase() as T;
  if (!Object.values(values).includes(up)) throw new BadRequestException(`Invalid ${label} "${v}"`);
  return up;
}

@Injectable()
export class MarketplaceRequestsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private rbac: RbacService,
    private references: ReferenceNumberService, // eng100-fx3
    private config: ConfigService,
  ) {}

  private get contactSharing() {
    return contactSharingOn((name) => this.config.get<string>(name));
  }

  // ─── Traveler-side: create a request ────────────────────────────────────
  async create(tenantId: string, author: Principal, dto: CreateMarketplaceRequestDto) {
    assertNotPlatformAccount(author);
    const travelerUserId = author.sub;
    // Accept either `serviceType` (Prisma field) or `category` (legacy/UI form field)
    const serviceType = dto.serviceType ?? dto.category;
    if (!serviceType) {
      throw new BadRequestException('serviceType (or category) is required');
    }
    if (dto.dateFrom && dto.dateTo && dto.dateTo.slice(0, 10) < dto.dateFrom.slice(0, 10)) {
      throw new BadRequestException('dateTo cannot be before dateFrom');
    }
    const created = await this.prisma.marketplaceRequest.create({
      data: {
        tenantId,
        travelerId: travelerUserId,
        serviceType,
        title: dto.title,
        description: dto.description,
        city: dto.city,
        dateFrom: dto.dateFrom ? new Date(dto.dateFrom) : null,
        dateTo: dto.dateTo ? new Date(dto.dateTo) : null,
        travelers: dto.travelers ?? 1,
        budgetMinCents: dto.budgetMinCents != null ? BigInt(dto.budgetMinCents) : null,
        budgetMaxCents: dto.budgetMaxCents != null ? BigInt(dto.budgetMaxCents) : null,
        currency: dto.currency ?? 'SAR',
        // Keys that start with "_" are the server's own records, such as the booking made from an offer.
        requirements: Object.fromEntries(Object.entries(dto.requirements ?? {}).filter(([key]) => !key.startsWith('_'))) as Prisma.InputJsonValue,
      },
    });
    return this.normalize(created);
  }

  async listForTraveler(travelerUserId: string, params: { page?: number; limit?: number; status?: string }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(50, Math.max(1, Number(params.limit ?? 20)));
    const where: any = { travelerId: travelerUserId };
    const status = parseEnum(RequestStatus, params.status, 'status');
    if (status) where.status = status;
    const [items, total] = await Promise.all([
      this.prisma.marketplaceRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { offers: { orderBy: { createdAt: 'desc' } } },
      }),
      this.prisma.marketplaceRequest.count({ where }),
    ]);
    const contactSharing = this.contactSharing;
    return { items: (await this.attachSellers(items.map((i) => this.normalize(i)))).map((r) => ({ ...r, contactSharing })), total, page, limit };
  }

  // ─── Provider-side: browse open requests of OTHER organizations ─────────
  async listOpen(provider: Principal, params: { page?: number; limit?: number; serviceType?: string }) {
    const page = Math.max(1, Number(params.page ?? 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(params.limit ?? 20) || 20));
    const serviceType =
      parseEnum(RequestServiceType, params.serviceType, 'serviceType') ??
      SERVICE_TYPE_BY_TENANT_TYPE[provider.tenantType];
    const where: Prisma.MarketplaceRequestWhereInput = {
      tenantId: { not: provider.tenantId },
      status: { in: ACCEPTING_OFFERS },
      ...(serviceType ? { serviceType } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.marketplaceRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        // Only the caller's own offers — never other providers' offers.
        include: {
          offers: { where: { providerId: provider.sub }, select: { id: true, status: true, providerId: true } },
          _count: { select: { offers: true } },
        },
      }),
      this.prisma.marketplaceRequest.count({ where }),
    ]);
    return { items: items.map((i) => this.normalize(i)), total, page, limit };
  }

  /**
   * Visible to: the requester; staff of the requester's organization unless it is the shared
   * traveler community; providers who made an offer (their own offers only); and providers
   * holding marketplace:listing:manage while the request accepts offers (no offers shown).
   */
  async findOne(id: string, user: Principal) {
    const [request] = await this.attachSellers([await this.findVisible(id, user)]);
    const [trip, contact] = await Promise.all([this.bookedTrip(request, user.sub), this.contactOf(id, user.sub)]);
    return { ...request, contactSharing: this.contactSharing, ...(trip ? { trip } : {}), ...(contact ? { contact } : {}) };
  }

  /**
   * How the two sides of an accepted offer reach each other: the provider sees the requester's name,
   * phone and email, the requester sees the provider's BUSINESS contact, and nobody else sees either.
   * Read fresh each time and only for one request (never in a list), so it ends when the booking is
   * cancelled, when either account is deleted or locked, or when one of the two blocks the other.
   */
  @SystemScoped('marketplace.offer-conversion')
  private async contactOf(requestId: string, viewerId: string): Promise<{ name: string | null; phone: string | null; email: string | null } | null> {
    if (!this.contactSharing) return null;
    const request = await this.prisma.marketplaceRequest.findUnique({ where: { id: requestId }, include: { offers: { where: { status: 'ACCEPTED' } } } });
    const offer = request?.offers.find((o) => o.id === request.acceptedOfferId);
    if (!request || request.status !== 'FULFILLED' || !offer?.contactSharedAt) return null;
    const isRequester = request.travelerId === viewerId;
    if (!isRequester && offer.providerId !== viewerId) return null;

    const active = { status: 'ACTIVE' as const, deletedAt: null };
    const [requester, provider, block] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: request.travelerId, ...active }, select: { firstName: true, lastName: true, phone: true, email: true } }),
      this.prisma.user.findFirst({ where: { id: offer.providerId, ...active }, select: { tenantId: true, tenant: { select: { slug: true, status: true, name: true } } } }),
      this.prisma.userBlock.findFirst({
        where: { OR: [{ blockerUserId: request.travelerId, blockedUserId: offer.providerId }, { blockerUserId: offer.providerId, blockedUserId: request.travelerId }] },
        select: { blockerUserId: true },
      }),
    ]);
    if (!requester || !provider?.tenant || block) return null;
    // Somebody who has left the business, or whose business is closed, is no longer that provider.
    if (provider.tenant.slug === COMMUNITY_TENANT_SLUG || ['SUSPENDED', 'CHURNED'].includes(provider.tenant.status)) return null;
    const vendor = await this.prisma.vendor.findFirst({
      where: { tenantId: provider.tenantId, ...(offer.vendorId ? { id: offer.vendorId } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { name: true, phone: true, email: true },
    });
    if (offer.vendorId && !vendor) return null;
    if (await this.bookingEnded(asObject(asObject(request.requirements)[CONVERSION_KEY]))) return null;

    if (isRequester) return { name: vendor?.name ?? provider.tenant.name, phone: vendor?.phone ?? null, email: vendor?.email ?? null };
    return { name: displayName(requester.firstName, requester.lastName), phone: requester.phone, email: requester.email };
  }

  /** Whether what was booked from the offer has been cancelled since. */
  private async bookingEnded(conversion: Record<string, any>): Promise<boolean> {
    const where = { id: String(conversion.resultId) };
    const select = { status: true } as const;
    const booked =
      conversion.kind === 'LISTING_BOOKING' ? await this.prisma.listingBooking.findUnique({ where, select })
      : conversion.kind === 'TRANSPORT_ASSIGNMENT' ? await this.prisma.transportAssignment.findUnique({ where, select })
      : conversion.kind === 'VISA_APPLICATION' ? await this.prisma.visaApplication.findUnique({ where, select })
      : null;
    return !!booked && ['CANCELLED', 'REFUNDED'].includes(String(booked.status));
  }

  /** When a transport offer has become a trip: the pickup as it stands now, for the two sides of it only. */
  @SystemScoped('marketplace.offer-conversion')
  private async bookedTrip(request: any, userId: string) {
    const conversion = asObject(asObject(request.requirements)[CONVERSION_KEY]);
    if (conversion.kind !== 'TRANSPORT_ASSIGNMENT') return null;
    const provider = (request.offers ?? []).some((o: any) => o.id === conversion.offerId && o.providerId === userId);
    if (request.travelerId !== userId && !provider) return null;
    return this.prisma.transportAssignment.findUnique({
      where: { id: conversion.resultId },
      select: { scheduledAt: true, status: true, passengerCount: true, pickupLocation: true, vehicle: { select: { plateNumber: true } } },
    });
  }

  private async findVisible(id: string, user: Principal) {
    const r = await this.prisma.marketplaceRequest.findUnique({
      where: { id },
      include: { offers: { orderBy: { createdAt: 'desc' } } },
    });
    if (!r) throw new NotFoundException('Request not found');
    if (r.travelerId === user.sub) return this.normalize(r);

    if (r.tenantId === user.tenantId) {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: r.tenantId }, select: { slug: true } });
      if (tenant && tenant.slug !== COMMUNITY_TENANT_SLUG) return this.normalize(r);
      throw new NotFoundException('Request not found');
    }

    const ownOffers = r.offers.filter((o) => o.providerId === user.sub);
    if (ownOffers.length) return this.normalize({ ...r, offers: ownOffers });

    if (
      ACCEPTING_OFFERS.includes(r.status) &&
      (await this.rbac.userHasPermissions(user.sub, user.tenantId, ['marketplace:listing:manage']))
    ) {
      return this.normalize({ ...r, offers: [] });
    }
    throw new NotFoundException('Request not found');
  }

  async close(travelerUserId: string, id: string) {
    const r = await this.prisma.marketplaceRequest.findUnique({
      where: { id },
      include: { offers: { where: { status: OfferStatus.PENDING }, select: { providerId: true } } },
    });
    if (!r || r.travelerId !== travelerUserId) throw new NotFoundException('Request not found');
    const { offers, ...request } = r;
    if (r.status === 'CLOSED') return this.normalize(request);
    // An accepted offer is an agreement with a provider; closing must not hide it.
    const closed = await this.prisma.marketplaceRequest.updateMany({
      where: { id, status: { not: 'FULFILLED' } },
      data: { status: 'CLOSED' },
    });
    if (!closed.count) throw new ConflictException('An offer on this request was accepted, so it cannot be closed');
    for (const providerId of new Set(offers.map((offer) => offer.providerId))) {
      await this.notifications.notifyUser(providerId, {
        actorUserId: travelerUserId, type: 'REQUEST_OFFER_REJECTED', title: 'A request you made an offer on was closed',
        body: `"${r.title}" no longer accepts offers.`, link: `/requests/${id}`, data: { requestId: id },
      });
    }
    return this.normalize(await this.prisma.marketplaceRequest.findUniqueOrThrow({ where: { id } }));
  }

  // ─── Provider sends an offer ─────────────────────────────────────────────
  async createOffer(provider: Principal, requestId: string, dto: CreateOfferDto) {
    const providerUserId = provider.sub;
    const req = await this.prisma.marketplaceRequest.findUnique({ where: { id: requestId } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.tenantId === provider.tenantId || req.travelerId === providerUserId) {
      throw new ForbiddenException("You cannot make an offer on your own organization's request");
    }
    if (!ACCEPTING_OFFERS.includes(req.status)) {
      throw new BadRequestException('This request is no longer accepting offers');
    }
    // The optional vendor link must be one of the caller organization's vendors.
    const vendorId = dto.vendorId
      ? (await findOwned<{ id: string }>(this.prisma.vendor, dto.vendorId, provider.tenantId, 'Vendor', {}, { id: true })).id
      : null;
    if (dto.validUntil && new Date(dto.validUntil).getTime() <= Date.now()) {
      throw new BadRequestException('validUntil must be in the future');
    }
    // FIX-05: validate/normalize so a missing title can't crash Prisma (500).
    const priceCents = Number(dto.priceCents ?? 0);
    if (!priceCents || priceCents <= 0) {
      throw new BadRequestException('Offer price must be greater than zero.');
    }
    const offer = await this.prisma.$transaction(async (tx) => {
      // The request as it is now: closing it at this moment must not be undone by a new offer.
      await tx.$queryRaw`SELECT id FROM marketplace.marketplace_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
      const { status } = await tx.marketplaceRequest.findUniqueOrThrow({ where: { id: requestId }, select: { status: true } });
      if (!ACCEPTING_OFFERS.includes(status)) throw new BadRequestException('This request is no longer accepting offers');
      // Move request to negotiation on first offer
      if (status === 'OPEN') await tx.marketplaceRequest.update({ where: { id: requestId }, data: { status: 'IN_NEGOTIATION' } });
      return tx.requestOffer.create({
        data: {
          requestId,
          providerId: providerUserId,
          vendorId,
          title: dto.title?.trim() || `Offer for ${req.title}`,
          description: dto.description,
          priceCents: BigInt(Math.round(priceCents)),
          currency: dto.currency ?? req.currency,
          validUntil: dto.validUntil ? new Date(dto.validUntil) : null,
        },
      });
    });
    // Notify traveler
    await this.notifications.notifyUser(req.travelerId, {
      actorUserId: providerUserId,
      type: 'REQUEST_OFFER',
      title: 'New offer on your request',
      body: `${offer.title}, ${formatMoney(offer.currency, offer.priceCents)}`,
      link: `/requests/${requestId}`,
      data: { requestId, offerId: offer.id },
      email: 'offer-received',
    });
    return this.normalizeOffer(offer);
  }

  // ─── Traveler accepts an offer ───────────────────────────────────────────
  async acceptOffer(travelerUserId: string, requestId: string, offerId: string, dto: AcceptOfferDto = {}) {
    const req = await this.prisma.marketplaceRequest.findUnique({ where: { id: requestId } });
    if (!req || req.travelerId !== travelerUserId) throw new NotFoundException('Request not found');
    if (!['OPEN', 'IN_NEGOTIATION'].includes(String(req.status))) {
      throw new BadRequestException(`Request is ${String(req.status).toLowerCase()} and can no longer accept offers`);
    }
    if (req.expiresAt && req.expiresAt < new Date()) throw new BadRequestException('Request has expired');
    const offer = await this.prisma.requestOffer.findUnique({ where: { id: offerId } });
    if (!offer || offer.requestId !== requestId) throw new NotFoundException('Offer not found');
    if (offer.status !== 'PENDING') throw new BadRequestException(`Offer is already ${offer.status.toLowerCase()}`);
    if (offer.validUntil && offer.validUntil < new Date()) throw new BadRequestException('Offer has expired');

    // Accept the chosen offer; auto-reject the rest
    let passedOver: { id: string; providerId: string }[] = [];
    // Both moves are conditional, so a request ends with one accepted offer at most and an
    // offer withdrawn in the meantime is not accepted.
    const accepted = await this.prisma.$transaction(async (tx) => {
      const fulfilled = await tx.marketplaceRequest.updateMany({
        where: { id: requestId, status: { in: ['OPEN', 'IN_NEGOTIATION'] } },
        data: { status: 'FULFILLED', acceptedOfferId: offerId },
      });
      if (!fulfilled.count) throw new ConflictException('This request can no longer accept offers');
      const chosen = await tx.requestOffer.updateMany({
        where: { id: offerId, status: OfferStatus.PENDING },
        // Only a screen that showed the notice sends shareContact, so older apps share nothing.
        data: { status: OfferStatus.ACCEPTED, respondedAt: new Date(), contactSharedAt: dto.shareContact === true && this.contactSharing ? new Date() : null },
      });
      if (!chosen.count) throw new ConflictException('Offer is no longer pending');
      const others = { requestId, id: { not: offerId }, status: OfferStatus.PENDING };
      passedOver = await tx.requestOffer.findMany({ where: others, select: { id: true, providerId: true } });
      await tx.requestOffer.updateMany({
        where: others,
        data: { status: OfferStatus.REJECTED, respondedAt: new Date() },
      });
      return tx.requestOffer.findUniqueOrThrow({ where: { id: offerId } });
    });

    // Notify the accepted provider
    await this.notifications.notifyUser(offer.providerId, {
      actorUserId: travelerUserId,
      type: 'REQUEST_OFFER_ACCEPTED',
      email: 'offer-accepted',
      title: 'Your offer was accepted',
      body: `Your offer on "${req.title}" was accepted.`,
      link: `/requests/${requestId}`,
      data: { requestId, offerId },
    });
    for (const other of passedOver) {
      await this.notifications.notifyUser(other.providerId, {
        actorUserId: travelerUserId,
        type: 'REQUEST_OFFER_REJECTED',
        title: 'Offer not accepted',
        body: `Another offer was chosen for "${req.title}".`,
        link: `/requests/${requestId}`,
        data: { requestId, offerId: other.id },
      });
    }
    return this.normalizeOffer(accepted);
  }

  async rejectOffer(travelerUserId: string, requestId: string, offerId: string) {
    const req = await this.prisma.marketplaceRequest.findUnique({ where: { id: requestId } });
    if (!req || req.travelerId !== travelerUserId) throw new NotFoundException('Request not found');
    if (!['OPEN', 'IN_NEGOTIATION'].includes(String(req.status))) {
      throw new BadRequestException(`Request is ${String(req.status).toLowerCase()} and can no longer accept offers`);
    }
    if (req.expiresAt && req.expiresAt < new Date()) throw new BadRequestException('Request has expired');
    const offer = await this.prisma.requestOffer.findUnique({ where: { id: offerId } });
    if (!offer || offer.requestId !== requestId) throw new NotFoundException('Offer not found');
    if (offer.status !== 'PENDING') throw new BadRequestException(`Offer is already ${offer.status.toLowerCase()}`);
    if (offer.validUntil && offer.validUntil < new Date()) throw new BadRequestException('Offer has expired');

    const res = await this.prisma.requestOffer.updateMany({
      where: { id: offerId, status: OfferStatus.PENDING },
      data: { status: OfferStatus.REJECTED, respondedAt: new Date() },
    });
    if (res.count !== 1) throw new ConflictException('Offer is no longer pending');
    const updated = await this.prisma.requestOffer.findUnique({ where: { id: offerId } });
    await this.notifications.notifyUser(offer.providerId, {
      actorUserId: travelerUserId,
      type: 'REQUEST_OFFER_REJECTED',
      title: 'Offer not accepted',
      body: `Your offer on "${req.title}" was not selected.`,
      link: `/requests/${requestId}`,
      data: { requestId, offerId },
    });
    return this.normalizeOffer(updated);
  }

  /**
   * Convert an accepted offer into a concrete booking record. Only the requester may convert,
   * only the ACCEPTED offer of the request, and only once. Everything is created inside the
   * PROVIDER's organization, from the provider's own vehicles / routes / listings, through the
   * same availability rules as the provider's own screens (F14):
   * - HOTEL / OTHER / PACKAGE → ListingBooking. A chosen listing must be live on the
   *   marketplace (published, not taken down, seller in good standing) and hold the party
   *   (its capacity, as for a direct booking). Listings carry no room inventory — the
   *   provider assigns rooms in its hotel workflow — so there is no room to double-book here.
   * - TRANSPORT → TransportAssignment, checked and counted by the transport workflow
   *   (vehicle active and large enough, route selling with seats left, no vehicle clash),
   *   with the vehicle and route rows locked so parallel bookings cannot oversell.
   * - VISA → VisaApplication in the provider's organization
   */
  // R05: the traveler's request creates rows in the PROVIDER organization (transport assignment,
  // visa application), so this is system-scoped; the checks below (request owner, accepted offer,
  // provider-owned references) are what keep it safe.
  @SystemScoped('marketplace.offer-conversion')
  async convertOfferToBooking(requestId: string, offerId: string, actorUserId: string, dto: ConvertOfferDto = {}) {
    const req = await this.prisma.marketplaceRequest.findUnique({ where: { id: requestId }, include: { offers: true } });
    if (!req) throw new NotFoundException('Request not found');
    const offer = req.offers.find((o) => o.id === offerId);
    // The requester converts; for TRANSPORT the offering provider may too, because
    // only the provider knows which of its vehicles will run the trip.
    const isRequester = req.travelerId === actorUserId;
    const isTransportProvider = req.serviceType === 'TRANSPORT' && offer?.providerId === actorUserId;
    if (!isRequester && !isTransportProvider) throw new NotFoundException('Request not found');
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.status !== 'ACCEPTED' || (req.acceptedOfferId && req.acceptedOfferId !== offerId)) {
      throw new BadRequestException('Offer must be accepted before conversion');
    }
    if (asObject(req.requirements)[CONVERSION_KEY]) {
      throw new ConflictException('This offer has already been converted');
    }

    // The provider's organization is the one that fulfils the booking.
    const providerUser = await this.prisma.user.findUnique({ where: { id: offer.providerId }, select: { tenantId: true } });
    if (!providerUser?.tenantId) throw new ConflictException('The provider of this offer is no longer available');
    const providerTenantId = providerUser.tenantId;

    // Resolve the provider's vendor: the offer's vendor only if it belongs to the provider organization.
    let vendor = offer.vendorId
      ? await this.prisma.vendor.findFirst({ where: { id: offer.vendorId, tenantId: providerTenantId } })
      : null;
    if (!vendor) vendor = await this.prisma.vendor.findFirst({ where: { tenantId: providerTenantId } });

    const isListingType = req.serviceType === 'HOTEL' || req.serviceType === 'OTHER' || req.serviceType === 'PACKAGE';
    if (!isListingType && req.serviceType !== 'TRANSPORT' && req.serviceType !== 'VISA') {
      throw new BadRequestException(`Conversion not yet supported for serviceType=${req.serviceType}`);
    }

    // Validate client-supplied references against the provider organization before writing anything.
    if (req.serviceType === 'TRANSPORT') {
      if (!dto.vehicleId) throw new BadRequestException('vehicleId required to convert transport offer');
      await findOwned(this.prisma.vehicle, dto.vehicleId, providerTenantId, 'Vehicle', {}, { id: true });
      if (dto.routeId) await findOwned(this.prisma.transportRoute, dto.routeId, providerTenantId, 'Route', {}, { id: true });
    }
    let chosenListing: { id: string } | null = null;
    if (isListingType && dto.listingId) {
      if (!vendor) throw new NotFoundException('Listing not found');
      // The same listings a traveler could book directly: live, not taken down, the provider's own.
      const live = await this.prisma.listing.findFirst({
        where: { AND: [PUBLIC_LISTING, { id: dto.listingId, vendor: { tenantId: providerTenantId } }] },
        select: { id: true, attributes: true },
      });
      if (!live) throw new NotFoundException('Listing not found');
      const partySize = req.travelers ?? 1;
      const capacity = listingCapacity(live.attributes);
      const maxParty = capacity != null ? Math.min(capacity, MAX_PARTY_SIZE) : MAX_PARTY_SIZE;
      if (partySize > maxParty) {
        throw new BadRequestException(`This listing takes at most ${maxParty} people; the request is for ${partySize}`);
      }
      chosenListing = { id: live.id };
    }
    if (isListingType && req.dateFrom && req.dateTo && req.dateTo < req.dateFrom) {
      throw new BadRequestException("The request's end date is before its start date");
    }

    if (isListingType && !vendor) {
      // Auto-create the provider's vendor record so the booking has a parent.
      const tenant = await this.prisma.tenant.findUnique({ where: { id: providerTenantId } });
      vendor = await this.prisma.vendor.create({
        data: {
          tenantId: providerTenantId,
          type: (tenant?.type as any) ?? 'OPERATOR',
          name: tenant?.name ?? 'Provider',
          email: tenant?.email ?? `vendor+${providerTenantId.slice(0, 8)}@umrahconnects.com`,
          country: tenant?.country ?? 'SA',
          status: 'PENDING_KYC',
          kycDocuments: [],
          images: [],
        },
      });
    }

    const result: any = await this.prisma.$transaction(async (tx) => {
      // Serialize conversions of the same request and re-check the one-time marker under the lock.
      await tx.$queryRaw`SELECT id FROM marketplace.marketplace_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
      const fresh = await tx.marketplaceRequest.findUnique({
        where: { id: requestId },
        select: { requirements: true, offers: { where: { id: offerId }, select: { status: true } } },
      });
      if (fresh?.offers[0]?.status !== 'ACCEPTED') throw new ConflictException('The provider of this offer is no longer available');
      const requirements = asObject(fresh?.requirements);
      if (requirements[CONVERSION_KEY]) throw new ConflictException('This offer has already been converted');

      let created: any;
      let kind: string;
      if (req.serviceType === 'TRANSPORT') {
        kind = 'TRANSPORT_ASSIGNMENT';
        const trip = {
          vehicleId: dto.vehicleId!,
          driverId: null,
          routeId: dto.routeId ?? null,
          scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : (req.dateFrom ?? new Date()),
          seats: dto.passengerCount ?? req.travelers ?? 1,
        };
        // The transport workflow's own checks, on locked vehicle / route rows (F14).
        await checkTrip(tx, providerTenantId, trip, { vehicleChanged: true, driverChanged: true, routeChanged: true, clashes: true });
        created = await tx.transportAssignment.create({
          data: {
            tenantId: providerTenantId,
            vehicleId: trip.vehicleId,
            routeId: trip.routeId ?? undefined,
            customerType: 'PLATFORM_USER',
            customerName: 'Traveler',
            scheduledAt: trip.scheduledAt,
            passengerCount: trip.seats,
            priceCents: BigInt(offer.priceCents),
            currency: offer.currency,
            status: 'CONFIRMED',
            notes: dto.notes ?? offer.description,
          },
        });
        // Seat counters and FULLY_BOOKED follow the trips, exactly as for a trip booked by the provider.
        await recountSeats(tx, providerTenantId, [created.vehicleId], [created.routeId]);
        created = { ...withoutUntrackedPayment(created), priceCents: Number(created.priceCents) };
      } else if (isListingType) {
        kind = 'LISTING_BOOKING';
        let listing: { id: string } | null = chosenListing;
        if (!listing) {
          // No listing chosen: record the negotiated service as a private, archived
          // listing of the provider. It never appears in the public catalogue (a
          // private offer must not become a public product) and the booking is not
          // attached to some unrelated listing the provider happens to have.
          listing = await tx.listing.create({
            data: {
              vendorId: vendor!.id,
              type: req.serviceType === 'HOTEL' ? 'hotel_room' : 'other',
              name: offer.title,
              description: offer.description,
              priceCents: BigInt(offer.priceCents),
              currency: offer.currency,
              pricingModel: 'PER_GROUP',
              attributes: { source: 'request_offer', requestId, offerId },
              status: 'ARCHIVED',
              isActive: false,
            },
            select: { id: true },
          });
        }
        const customer = await tx.user.findUnique({ where: { id: req.travelerId }, select: { firstName: true, lastName: true } });
        const booking = await tx.listingBooking.create({
          data: {
            listingId: listing.id,
            customerUserId: req.travelerId,
            // Cleared again when the customer deletes their account.
            customerName: displayName(customer?.firstName, customer?.lastName),
            partySize: req.travelers ?? 1,
            totalAmountCents: BigInt(offer.priceCents),
            currency: offer.currency,
            startDate: req.dateFrom ?? undefined,
            endDate: req.dateTo ?? undefined,
            status: 'CONFIRMED',
            paymentStatus: 'UNPAID',
            notes: dto.notes ?? offer.description,
          },
        });
        created = { ...booking, totalAmountCents: Number(booking.totalAmountCents) };
      } else {
        kind = 'VISA_APPLICATION';
        // A12-3: the PROVIDER organization's own sequence (this whole conversion runs
        // in system scope, so the counter of another organization is writable here).
        // Allocated on the service, not on `tx`: the number must survive as spent even
        // if this transaction rolls back, and it must not hold the counter's row lock.
        const appNo = await this.references.next(providerTenantId, 'VISA', async (ref) =>
          (await this.prisma.visaApplication.count({
            where: { tenantId: providerTenantId, applicationNumber: ref },
          })) > 0,
        );
        const visa = await tx.visaApplication.create({
          data: {
            tenantId: providerTenantId,
            regulatorySystem: 'NUSUK_MASAR' as any,
            status: 'NOT_STARTED' as any,
            applicantName: 'Traveler',
            visaType: req.title,
            destinationCountry: 'SA',
            applicationNumber: appNo,
            requiredDocuments: ['PASSPORT', 'PHOTO'],
            priceCents: BigInt(offer.priceCents),
            currency: offer.currency,
            notes: dto.notes ?? offer.description,
            documents: [],
            timeline: [{ at: new Date().toISOString(), event: 'CREATED_FROM_REQUEST', requestId }],
          },
        });
        created = { ...withoutUntrackedPayment(visa), priceCents: Number((visa as any).priceCents) };
      }

      await tx.marketplaceRequest.update({
        where: { id: requestId },
        data: {
          requirements: {
            ...requirements,
            [CONVERSION_KEY]: { offerId, kind, resultId: created.id, at: new Date().toISOString() },
          } as Prisma.InputJsonValue,
        },
      });
      return created;
    });

    // Tell the provider and the traveler; whichever of them did it is skipped. A provider converts
    // only transport, so the traveler hears about a pickup.
    const data = { requestId, offerId, conversionResultId: result.id };
    await this.notifications.notifyUser(offer.providerId, {
      actorUserId, type: 'REQUEST_OFFER_ACCEPTED', title: 'Booking created from your offer',
      body: `A booking was generated for "${req.title}".`, link: `/requests/${requestId}`, data,
    });
    await this.notifications.notifyUser(req.travelerId, {
      actorUserId, type: 'BOOKING_STATUS', title: 'Your trip is scheduled',
      body: `The pickup for "${req.title}" is set. Open the request to see when.`, link: `/requests/${requestId}`, data, email: 'booking-confirmed',
    });
    return result;
  }

  /** Provider sees offers they've sent. */
  async listMyOffers(providerUserId: string, params: { page?: number; limit?: number; status?: string }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(50, Math.max(1, Number(params.limit ?? 20)));
    const where: any = { providerId: providerUserId };
    const status = parseEnum(OfferStatus, params.status, 'status');
    if (status) where.status = status;
    const [items, total] = await Promise.all([
      this.prisma.requestOffer.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { request: true },
      }),
      this.prisma.requestOffer.count({ where }),
    ]);
    return { items: items.map((o) => this.normalizeOffer(o)), total, page, limit };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  /**
   * Adds `seller` to every offer: the offer's seller profile when it has one,
   * otherwise the provider's organization — so a traveler compares real sellers
   * instead of anonymous user ids.
   */
  private async attachSellers(requests: any[]): Promise<any[]> {
    const offers = requests.flatMap((r) => (Array.isArray(r?.offers) ? r.offers : []));
    if (!offers.length) return requests;
    const vendorIds = [...new Set(offers.map((o: any) => o.vendorId).filter(Boolean))] as string[];
    const providerIds = [...new Set(offers.map((o: any) => o.providerId).filter(Boolean))] as string[];
    const [vendors, providers] = await Promise.all([
      vendorIds.length
        ? this.prisma.vendor.findMany({
            where: { id: { in: vendorIds } },
            select: { id: true, name: true, status: true, verifiedAt: true },
          })
        : Promise.resolve([]),
      this.prisma.user.findMany({
        where: { id: { in: providerIds } },
        select: { id: true, tenant: { select: { name: true } } },
      }),
    ]);
    const vendorById = new Map(vendors.map((v) => [v.id, v]));
    const orgByUser = new Map(providers.map((u) => [u.id, u.tenant?.name ?? null]));
    const seller = (o: any) => {
      const v = o.vendorId ? vendorById.get(o.vendorId) : undefined;
      if (v) return { name: v.name, vendorId: v.id, verified: !!v.verifiedAt || v.status === 'VERIFIED' };
      const org = orgByUser.get(o.providerId);
      return org ? { name: org, vendorId: null, verified: false } : null;
    };
    return requests.map((r) =>
      Array.isArray(r?.offers) ? { ...r, offers: r.offers.map((o: any) => ({ ...o, seller: seller(o) })) } : r,
    );
  }
  private normalize(r: any): any {
    return {
      ...r,
      budgetMinCents: r.budgetMinCents != null ? Number(r.budgetMinCents) : null,
      budgetMaxCents: r.budgetMaxCents != null ? Number(r.budgetMaxCents) : null,
      offers: Array.isArray(r.offers) ? r.offers.map((o: any) => this.normalizeOffer(o)) : undefined,
    };
  }
  private normalizeOffer(o: any): any {
    return o ? { ...o, priceCents: Number(o.priceCents ?? 0) } : o;
  }
}
