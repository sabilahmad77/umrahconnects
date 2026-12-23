import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TenantType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { withSystemScope } from '../../prisma/db-context';
import { formatMoney, statusWords } from '../../common/display';
import { IDEMPOTENCY_RETENTION_MS } from '../../common/idempotency/idempotency.interceptor';
import type { NoticeEmail } from '../notifications/notice-emails';
import { NotificationsService } from '../notifications/notifications.service';
import { MediaRegistryService } from '../storage/media-registry.service';
import { AuditService } from '../audit/audit.service';
import { PaymentsService } from '../payments/payments.service';
import type { Principal } from '../auth/principal';
import { requireId } from '../../common/tenant-scope';
import {
  CreateListingBookingDto,
  CreateListingInquiryDto,
  MAX_PARTY_SIZE,
  PRICING_MODELS,
  RateVendorDto,
  UpdateListingBookingDto,
} from './dto/marketplace.dto';
import { CreateListingDto } from './dto/create-listing.dto';
import { UpdateListingDto } from './dto/update-listing.dto';
import { MyListingsQueryDto, QueryListingDto } from './dto/query-listing.dto';
import { CreateVendorDto, UpdateVendorDto } from './dto/create-vendor.dto';
import { AcceptQuoteDto, CreateQuoteDto, RespondQuoteDto } from './dto/create-quote.dto';
import {
  assertListingTransition,
  assertOwnerMayChangeStatus,
  CATEGORY_TYPES,
  listingCapacity,
  NOT_TAKEN_DOWN,
  PUBLIC_LISTING,
  VISIBLE_VENDOR,
  listingOrderBy,
  normalizeAttributes,
  normalizePricingModel,
  pageWindow,
  priceCentsFrom,
} from './listing-rules';

/** Optional means "leave it as it is"; these can be replaced but not emptied. */
function refuseNull<T extends object>(dto: T, fields: (keyof T & string)[]) {
  for (const f of fields) if (dto[f] === null) throw new BadRequestException(`${f} cannot be empty`);
}

/** Vendor fields that are safe to expose on public routes (never KYC documents or contact details). */
const PUBLIC_VENDOR_SELECT = {
  id: true,
  tenantId: true, // names the organization (withOrganizations); toPublicVendor drops it
  name: true,
  nameAr: true,
  type: true,
  status: true,
  description: true,
  city: true,
  country: true,
  rating: true,
  ratingCount: true,
  logoUrl: true,
  images: true,
  verifiedAt: true,
  createdAt: true,
} as const;

/** A seller's own view of its profile: contact details included, KYC material never. */
const OWN_VENDOR_SELECT = {
  ...PUBLIC_VENDOR_SELECT,
  email: true,
  phone: true,
  website: true,
  address: true,
  updatedAt: true,
} as const;


/** Allowed provider-driven booking status transitions. PAID / REFUNDED are set by the payments module. */
const BOOKING_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['COMPLETED', 'CANCELLED'],
  PAID: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
  REFUNDED: [],
};

/** The ratings a seller's score is made of: each is for one completed booking. */
const COUNTED_RATING: Prisma.VendorRatingWhereInput = { bookingId: { not: null } };

const toPublicVendor = <T extends { verifiedAt?: Date | null; status?: string }>(v: T) => {
  const { verifiedAt, tenantId: _tenantId, ...rest } = v as any;
  return { ...rest, verified: !!verifiedAt || v.status === 'VERIFIED' };
};

/** The public face of a listing: no internal flags, counts or organization ids. */
function toPublicListing(l: any) {
  return {
    id: l.id,
    vendorId: l.vendorId,
    type: l.type,
    name: l.name,
    nameAr: l.nameAr,
    description: l.description,
    priceCents: Number(l.priceCents),
    currency: l.currency,
    pricingModel: l.pricingModel,
    attributes: l.attributes ?? {},
    imageUrls: l.imageUrls ?? [],
    city: l.city ?? null,
    status: l.status,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    ...(l.vendor ? { vendor: toPublicVendor(l.vendor) } : {}),
  };
}

/**
 * The owner's view: the whole row with money as numbers. A takedown and its reason
 * are shown to the owner; which platform user decided is not.
 */
function toOwnerListing(l: any) {
  const { moderatedBy: _moderatedBy, ...row } = l;
  return { ...row, priceCents: Number(l.priceCents), ...(l.vendor ? { vendor: toPublicVendor(l.vendor) } : {}) };
}

const dateOnly = (iso: string) => iso.slice(0, 10);

/** CreateVendorDto.type → Vendor.type (TenantType). OTHER keeps the caller organization's type. */
const VENDOR_TYPE_TO_TENANT_TYPE: Record<string, string> = {
  HOTEL: 'VENDOR_HOTEL',
  TRANSPORT: 'VENDOR_TRANSPORT',
  GUIDE: 'VENDOR_GUIDE',
  CATERING: 'VENDOR_CATERING',
  VISA_AGENT: 'VENDOR_VISA',
};

const insensitive = (value: string) => ({ contains: value, mode: 'insensitive' as const });

/** The reference a customer can quote about a marketplace booking, which has no number of its own. */
export const listingBookingReference = (id: string) => id.slice(0, 8).toUpperCase();

const QUOTE_PARTIES = { vendor: { select: { name: true, tenantId: true } } } as const;

@Injectable()
export class MarketplaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly media: MediaRegistryService,
    private readonly audit: AuditService,
    private readonly payments: PaymentsService,
  ) {}

  // ── Ownership helpers ────────────────────────────────────────────────────────

  /** A listing whose vendor belongs to `tenantId`; foreign/unknown ids → 404. */
  async findOwnedListing(tenantId: string, id: string) {
    const safeId = requireId(id, 'Listing');
    if (!tenantId) throw new NotFoundException('Listing not found');
    const listing = await this.prisma.listing.findFirst({ where: { id: safeId, vendor: { tenantId } } });
    if (!listing) throw new NotFoundException('Listing not found');
    return listing;
  }

  /** The seller profile a new listing belongs to: the one named (if it is the caller's), else the first. */
  private async resolveOwnVendor(tenantId: string, vendorId?: string, type?: string) {
    if (vendorId) {
      const vendor = await this.prisma.vendor.findFirst({
        where: { id: requireId(vendorId, 'Vendor'), tenantId },
        select: { id: true },
      });
      if (!vendor) throw new NotFoundException('Vendor not found');
      return vendor.id;
    }
    const first = await this.prisma.vendor.findFirst({
      where: { tenantId, ...(type ? { type: type as TenantType } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (first) return first.id;
    // API clients that skip the seller-profile step get one built from the organization profile.
    return (await this.createVendorFromTenant(tenantId, type)).id;
  }

  /**
   * A seller chooses its own marketplace name, so beside it goes the name of the organization the
   * platform approved. Null while the organization is not approved, or is suspended or closed.
   */
  private async withOrganizations<V extends { tenantId?: string | null }>(vendors: V[]) {
    const ids = [...new Set(vendors.flatMap((v) => (v.tenantId ? [v.tenantId] : [])))];
    const approved = ids.length
      ? await this.prisma.tenant.findMany({
          where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(approved.map((t) => [t.id, t.name]));
    return vendors.map((v) => ({ ...v, organizationName: (v.tenantId && names.get(v.tenantId)) || null }));
  }

  /** The same for rows that carry their seller as `vendor` (listings, quotes). */
  private async withSellers<R extends { vendor: { tenantId?: string | null } }>(rows: R[]) {
    const vendors = await this.withOrganizations(rows.map((row) => row.vendor));
    return rows.map((row, i) => ({ ...row, vendor: vendors[i] }));
  }

  private async createVendorFromTenant(tenantId: string, type?: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Organization not found');
    return this.prisma.vendor.create({
      data: {
        tenantId,
        type: (type as TenantType) ?? tenant.type,
        name: tenant.name,
        email: tenant.email,
        phone: tenant.phone ?? undefined,
        country: tenant.country ?? 'SA',
        status: 'PENDING_KYC',
        kycDocuments: [],
        images: [],
      },
    });
  }

  // ── Listings: public catalogue ────────────────────────────────────────────────

  private searchConditions(query: { search?: string; category?: string }): Prisma.ListingWhereInput[] {
    const and: Prisma.ListingWhereInput[] = [];
    if (query.category) and.push({ type: { in: CATEGORY_TYPES[query.category] ?? [query.category] } });
    const q = query.search?.trim();
    if (q) {
      and.push({
        OR: [
          { name: insensitive(q) },
          { nameAr: insensitive(q) },
          { description: insensitive(q) },
          { city: insensitive(q) },
          { vendor: { name: insensitive(q) } },
        ],
      });
    }
    return and;
  }

  async searchListings(query: QueryListingDto) {
    const { page, limit, skip } = pageWindow(query.page, query.limit);
    const and: Prisma.ListingWhereInput[] = [PUBLIC_LISTING, ...this.searchConditions(query)];
    if (query.vendorId) and.push({ vendorId: query.vendorId });
    if (query.city) and.push({ city: insensitive(query.city.trim()) });
    if (query.currency) and.push({ currency: query.currency });
    if (query.minPriceCents != null || query.maxPriceCents != null) {
      if (query.minPriceCents != null && query.maxPriceCents != null && query.minPriceCents > query.maxPriceCents) {
        throw new BadRequestException('The minimum price cannot be higher than the maximum price');
      }
      and.push({
        priceCents: {
          ...(query.minPriceCents != null ? { gte: BigInt(query.minPriceCents) } : {}),
          ...(query.maxPriceCents != null ? { lte: BigInt(query.maxPriceCents) } : {}),
        },
      });
    }
    const where: Prisma.ListingWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        skip,
        take: limit,
        orderBy: listingOrderBy(query.sort),
        include: { vendor: { select: PUBLIC_VENDOR_SELECT } },
      }),
      this.prisma.listing.count({ where }),
    ]);
    return {
      items: (await this.withSellers(rows)).map(toPublicListing),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async findPublicListing(id: string) {
    const listing = await this.prisma.listing.findFirst({
      where: { ...PUBLIC_LISTING, id: requireId(id, 'Listing') },
      include: { vendor: { select: PUBLIC_VENDOR_SELECT } },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    return toPublicListing((await this.withSellers([listing]))[0]);
  }

  /**
   * The listing detail page, for whoever is looking (A12-5, eng100-fx3).
   *
   * The seller view used to live behind GET /listings/mine/:id, which answers 404
   * to everyone else. The page could not know in advance whether it was the owner,
   * so it asked — and every HOTEL_MANAGER, TRANSPORT_MANAGER or VISA_OFFICER
   * (they all hold marketplace:listing:manage) got a 404 and a console error on
   * every listing they do not own. Ownership is the server's to decide, so this
   * one route answers it: the owning organization gets its own row in any status
   * with `isOwner: true`, everyone else the published listing with `isOwner: false`,
   * and nothing 404s as part of a normal page load.
   */
  async listingDetail(id: string, tenantId?: string | null) {
    const listingId = requireId(id, 'Listing');
    if (tenantId) {
      const owned = await this.prisma.listing.findFirst({
        where: { id: listingId, vendor: { tenantId } },
        include: {
          vendor: { select: PUBLIC_VENDOR_SELECT },
          _count: { select: { inquiries: true, bookings: true, quotes: true } },
        },
      });
      if (owned) return { ...toOwnerListing((await this.withSellers([owned]))[0]), isOwner: true };
    }
    return { ...(await this.findPublicListing(listingId)), isOwner: false };
  }

  // ── Listings: the seller's own ────────────────────────────────────────────────

  async myListings(tenantId: string, query: MyListingsQueryDto) {
    const { page, limit, skip } = pageWindow(query.page, query.limit);
    const and: Prisma.ListingWhereInput[] = [{ vendor: { tenantId } }, ...this.searchConditions(query)];
    if (query.status) and.push({ status: query.status });
    const where: Prisma.ListingWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        skip,
        take: limit,
        orderBy: listingOrderBy(query.sort),
        include: {
          vendor: { select: PUBLIC_VENDOR_SELECT },
          _count: { select: { inquiries: true, bookings: true, quotes: true } },
        },
      }),
      this.prisma.listing.count({ where }),
    ]);
    return {
      items: (await this.withSellers(rows)).map(toOwnerListing),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async myListing(tenantId: string, id: string) {
    await this.findOwnedListing(tenantId, id);
    const listing = await this.prisma.listing.findUniqueOrThrow({
      where: { id },
      include: {
        vendor: { select: PUBLIC_VENDOR_SELECT },
        _count: { select: { inquiries: true, bookings: true, quotes: true } },
      },
    });
    return toOwnerListing((await this.withSellers([listing]))[0]);
  }

  async createListing(tenantId: string, dto: CreateListingDto) {
    const vendorId = await this.resolveOwnVendor(tenantId, dto.vendorId, dto.vendorType);
    const attributes = normalizeAttributes(dto.attributes);
    const city = dto.city?.trim() || (typeof attributes.city === 'string' ? attributes.city.trim() : '');
    if (city) attributes.city = city;
    if (dto.maxCapacity != null) attributes.maxCapacity = dto.maxCapacity;
    const imageUrls = dto.imageUrls ?? [];
    await this.media.assertListingImages(tenantId, imageUrls);

    const listing = await this.prisma.listing.create({
      data: {
        vendorId,
        type: dto.category,
        name: dto.title.trim(),
        nameAr: dto.titleAr,
        description: dto.description,
        priceCents: priceCentsFrom(dto) ?? 0n,
        currency: dto.currency ?? 'SAR',
        pricingModel: normalizePricingModel(dto.pricingModel ?? dto.unit ?? 'PER_PERSON', PRICING_MODELS),
        attributes: attributes as Prisma.InputJsonObject,
        imageUrls,
        city: city ? city.slice(0, 100) : null,
        status: dto.status ?? 'PUBLISHED',
        isActive: true,
      },
      include: { vendor: { select: PUBLIC_VENDOR_SELECT } },
    });
    return toOwnerListing((await this.withSellers([listing]))[0]);
  }

  async updateListing(tenantId: string, id: string, dto: UpdateListingDto) {
    const existing = await this.findOwnedListing(tenantId, id);
    refuseNull(dto, ['title', 'name', 'category', 'imageUrls', 'status', 'attributes']);
    const data: Prisma.ListingUpdateInput = {};

    const name = dto.name ?? dto.title;
    if (name !== undefined) data.name = name.trim();
    const nameAr = dto.nameAr ?? dto.titleAr;
    if (nameAr !== undefined) data.nameAr = nameAr || null;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.category !== undefined) data.type = dto.category;
    const price = priceCentsFrom(dto);
    if (price !== undefined) data.priceCents = price;
    if (dto.currency !== undefined) data.currency = dto.currency;
    if (dto.pricingModel !== undefined || dto.unit !== undefined) {
      data.pricingModel = normalizePricingModel(dto.pricingModel ?? dto.unit, PRICING_MODELS);
    }

    // Category details replace the old ones when sent; city and capacity are merged in.
    let attributes: Record<string, unknown> | undefined =
      dto.attributes !== undefined ? normalizeAttributes(dto.attributes) : undefined;
    if (dto.city !== undefined || dto.maxCapacity !== undefined) {
      attributes = { ...((attributes ?? existing.attributes ?? {}) as Record<string, unknown>) };
      if (dto.maxCapacity != null) attributes.maxCapacity = dto.maxCapacity;
      if (dto.city !== undefined) {
        const city = dto.city?.trim() ?? '';
        if (city) attributes.city = city;
        else delete attributes.city;
      }
    }
    if (attributes) {
      data.attributes = attributes as Prisma.InputJsonObject;
      data.city = typeof attributes.city === 'string' && attributes.city ? attributes.city.slice(0, 100) : null;
    }

    if (dto.imageUrls !== undefined) {
      await this.media.assertListingImages(tenantId, dto.imageUrls, existing.imageUrls);
      data.imageUrls = dto.imageUrls;
    }
    if (dto.status !== undefined) {
      // A platform takedown is not the owner's to undo (F2): no publish, no restore to draft.
      if (dto.status !== existing.status) assertOwnerMayChangeStatus(existing);
      assertListingTransition(existing.status, dto.status);
      data.status = dto.status;
      // `isActive` is the soft-delete flag: only an archived listing is inactive.
      data.isActive = dto.status !== 'ARCHIVED';
    }

    const listing = await this.prisma.listing.update({
      where: { id: existing.id },
      data,
      include: {
        vendor: { select: PUBLIC_VENDOR_SELECT },
        _count: { select: { inquiries: true, bookings: true, quotes: true } },
      },
    });
    return toOwnerListing((await this.withSellers([listing]))[0]);
  }

  /** Soft delete: the listing leaves the catalogue; its inquiries, quotes and bookings stay. */
  async archiveListing(tenantId: string, id: string) {
    const existing = await this.findOwnedListing(tenantId, id);
    if (existing.status === 'ARCHIVED' && !existing.isActive) return toOwnerListing(existing);
    const listing = await this.prisma.listing.update({
      where: { id: existing.id },
      data: { status: 'ARCHIVED', isActive: false },
    });
    return toOwnerListing(listing);
  }

  // ── Inquiries (lightweight contact-vendor request) ──────────────────────────
  async createInquiry(listingId: string, userId: string | null, dto: CreateListingInquiryDto) {
    const listing = await this.prisma.listing.findFirst({
      where: { ...PUBLIC_LISTING, id: requireId(listingId, 'Listing') },
      include: { vendor: true },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    const details = {
      listingId: listing.id,
      fromUserId: userId && userId.length === 36 ? userId : null,
      fromName: dto.name ?? dto.fromName ?? null,
      fromEmail: dto.email ?? dto.fromEmail ?? null,
      fromPhone: dto.phone ?? dto.fromPhone ?? null,
      message: dto.message ?? '',
      partySize: dto.partySize ?? null,
      startDate: dto.startDate ? new Date(dto.startDate) : null,
      endDate: dto.endDate ? new Date(dto.endDate) : null,
      status: 'NEW',
    };
    // This route is open to visitors, so Idempotency-Key does not reach it. The same question sent
    // again by the same person while it waits for an answer is a retry: the seller gets it once.
    if (details.fromUserId) {
      const waiting = await this.prisma.listingInquiry.findFirst({
        where: { ...details, createdAt: { gt: new Date(Date.now() - IDEMPOTENCY_RETENTION_MS) } },
        orderBy: { createdAt: 'desc' },
      });
      if (waiting) return waiting;
    }
    const inq = await this.prisma.listingInquiry.create({ data: details });
    await this.notifications.notifyTeam(listing.vendor.tenantId, 'marketplace:listing:manage', {
      actorUserId: userId ?? undefined,
      type: 'REQUEST_OFFER',
      title: `New inquiry on "${listing.name}"`,
      body: dto.message?.slice(0, 200),
      link: `/marketplace/${listing.id}`,
      data: { listingId: listing.id, inquiryId: inq.id },
      email: 'inquiry-received',
    });
    return inq;
  }

  /** Inquiries on one listing, or on every listing of the organization. */
  async listInquiries(filter: { listingId?: string; tenantId?: string }) {
    const where: Prisma.ListingInquiryWhereInput = {};
    if (filter.listingId) where.listingId = filter.listingId;
    if (filter.tenantId) where.listing = { vendor: { tenantId: filter.tenantId } };
    return this.prisma.listingInquiry.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { listing: { select: { id: true, name: true, type: true, vendorId: true } } },
    });
  }

  /** What the sender may read back: their own message and the seller's reply. */
  async listSentInquiries(userId: string) {
    return this.prisma.listingInquiry.findMany({
      where: { fromUserId: requireId(userId, 'User') },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, listingId: true, message: true, partySize: true, startDate: true, endDate: true,
        status: true, response: true, respondedAt: true, createdAt: true,
        listing: { select: { id: true, name: true, type: true } },
      },
    });
  }

  async respondInquiry(tenantId: string, actorUserId: string, id: string, response: string, status: string = 'RESPONDED') {
    const safeId = requireId(id, 'Inquiry');
    if (!tenantId) throw new NotFoundException('Inquiry not found');
    const inquiry = await this.prisma.listingInquiry.findFirst({
      where: { id: safeId, listing: { vendor: { tenantId } } },
      select: { id: true, fromUserId: true, listing: { select: { id: true, name: true } } },
    });
    if (!inquiry) throw new NotFoundException('Inquiry not found');
    const answered = await this.prisma.listingInquiry.update({
      where: { id: safeId },
      data: { response, status: status ?? 'RESPONDED', respondedAt: new Date() },
    });
    if (response?.trim()) {
      await this.notifications.notifyUser(inquiry.fromUserId, {
        actorUserId,
        type: 'REQUEST_OFFER',
        title: `Reply to your inquiry about "${inquiry.listing.name}"`,
        body: response.trim().slice(0, 500),
        link: `/marketplace/${inquiry.listing.id}`,
        data: { listingId: inquiry.listing.id, inquiryId: safeId },
        email: 'inquiry-answered',
      });
    }
    return answered;
  }

  // ── Bookings on a listing ────────────────────────────────────────────────
  async createBooking(listingId: string, customerUserId: string, dto: CreateListingBookingDto) {
    const listing = await this.prisma.listing.findFirst({
      where: { ...PUBLIC_LISTING, id: requireId(listingId, 'Listing') },
      include: { vendor: { select: { tenantId: true } } },
    });
    if (!listing) throw new NotFoundException('Listing not found');

    const partySize = dto.partySize ?? 1;
    const capacity = listingCapacity(listing.attributes);
    const maxParty = capacity != null ? Math.min(capacity, MAX_PARTY_SIZE) : MAX_PARTY_SIZE;
    if (!Number.isInteger(partySize) || partySize < 1 || partySize > maxParty) {
      throw new BadRequestException(`partySize must be a whole number between 1 and ${maxParty}`);
    }

    // Dates: start must not be in the past (one day of grace for time zones), end ≥ start.
    if (dto.endDate && !dto.startDate) throw new BadRequestException('startDate is required when endDate is given');
    if (dto.startDate) {
      const earliest = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (dateOnly(dto.startDate) < earliest) throw new BadRequestException('startDate cannot be in the past');
    }
    if (dto.startDate && dto.endDate && dateOnly(dto.endDate) < dateOnly(dto.startDate)) {
      throw new BadRequestException('endDate cannot be before startDate');
    }

    // Server-computed total from the listing's pricing model; client totals are never trusted.
    const price = BigInt(listing.priceCents);
    const model = String(listing.pricingModel ?? '').toUpperCase();
    let totalAmountCents: bigint;
    if (price <= 0n) {
      throw new BadRequestException('This listing has no set price. Send an inquiry or a service request instead.');
    } else if (model === 'PER_PERSON') {
      totalAmountCents = price * BigInt(partySize);
    } else if (model === 'PER_GROUP') {
      totalAmountCents = price;
    } else {
      throw new BadRequestException(
        `Listings priced ${model || 'this way'} cannot be booked directly. Send an inquiry or a service request to get a quote.`,
      );
    }
    if (dto.totalAmountCents != null && BigInt(dto.totalAmountCents) !== totalAmountCents) {
      throw new BadRequestException('The booking total has changed. Refresh the listing and try again.');
    }

    const booking = await this.prisma.$transaction(async (tx) => {
      // Still on sale, and held so until the booking is stored: a listing being taken down at
      // this moment (its last member leaving) either sees this booking or stops it.
      const live = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM marketplace.listings
         WHERE id = ${listing.id}::uuid AND status = 'PUBLISHED' AND is_active FOR SHARE`;
      if (!live.length) throw new NotFoundException('Listing not found');
      return tx.listingBooking.create({
        data: {
          listingId: listing.id,
          customerUserId,
          customerName: dto.customerName ?? dto.name ?? 'Customer',
          customerEmail: dto.customerEmail ?? dto.email,
          customerPhone: dto.customerPhone ?? dto.phone,
          startDate: dto.startDate ? new Date(dto.startDate) : undefined,
          endDate: dto.endDate ? new Date(dto.endDate) : undefined,
          partySize,
          totalAmountCents,
          currency: listing.currency,
          status: 'PENDING',
          paymentStatus: 'UNPAID',
          notes: dto.notes,
        },
      });
    });
    await this.notifications.notifyTeam(listing.vendor.tenantId, 'marketplace:listing:manage', {
      actorUserId: customerUserId,
      type: 'BOOKING_CREATED',
      title: `New booking for "${listing.name}"`,
      body: `${partySize} ${partySize === 1 ? 'person' : 'people'}, ${formatMoney(booking.currency, totalAmountCents)}. Confirm or decline it.`,
      link: `/marketplace/${listing.id}`,
      data: { listingId: listing.id, listingBookingId: booking.id },
      email: 'booking-new',
    });
    return { ...booking, totalAmountCents: Number((booking as any).totalAmountCents) };
  }

  /** Bookings on one listing, or on every listing of an organization. */
  async listBookings(filter: { listingId?: string; tenantId?: string }) {
    const where: Prisma.ListingBookingWhereInput = {};
    if (filter.listingId) where.listingId = filter.listingId;
    if (filter.tenantId) where.listing = { vendor: { tenantId: filter.tenantId } };
    const items = await this.prisma.listingBooking.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { listing: { select: { id: true, name: true, type: true, vendorId: true } } },
    });
    const money = await this.payments.listingBookingMoney(items.map((b) => b.id));
    return items.map((b: any) => ({ ...b, totalAmountCents: Number(b.totalAmountCents), ...money.get(b.id) }));
  }

  /** The bookings a customer placed, each with its seller and the customer's own rating of it. */
  async listOwnBookings(userId: string) {
    const items = await this.prisma.listingBooking.findMany({
      where: { customerUserId: userId },
      orderBy: { createdAt: 'desc' },
      include: {
        listing: {
          select: { id: true, name: true, type: true, vendorId: true, vendor: { select: { name: true, tenantId: true } } },
        },
        rating: { select: { score: true } },
      },
    });
    const listings = await this.withSellers(items.map((b) => b.listing));
    const money = await this.payments.listingBookingMoney(items.map((b) => b.id));
    return items.map((b, i) => {
      const { vendor, ...listing } = listings[i];
      return {
        ...b,
        totalAmountCents: Number(b.totalAmountCents),
        ...money.get(b.id),
        listing: { ...listing, vendor: { name: vendor.name, organizationName: vendor.organizationName } },
      };
    });
  }

  async updateBooking(tenantId: string, id: string, dto: UpdateListingBookingDto, actor?: Principal) {
    if (dto.paymentStatus !== undefined) {
      throw new BadRequestException('paymentStatus cannot be set here; it is updated by the payments module');
    }
    if (dto.totalAmountCents !== undefined) {
      throw new BadRequestException('totalAmountCents cannot be changed; it is computed from the listing');
    }
    const safeId = requireId(id, 'Booking');
    if (!tenantId) throw new NotFoundException('Booking not found');
    const existing = await this.prisma.listingBooking.findFirst({
      where: { id: safeId, listing: { vendor: { tenantId } } },
      include: { listing: { select: { name: true } } },
    });
    if (!existing) throw new NotFoundException('Booking not found');

    const data: any = {};
    if (dto.status !== undefined && dto.status !== existing.status) {
      const from = String(existing.status).toUpperCase();
      const allowed = BOOKING_TRANSITIONS[from] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException(
          dto.status === 'PAID' || dto.status === 'REFUNDED'
            ? `${dto.status} is set by the payments module`
            : `Cannot change a ${from} booking to ${dto.status}`,
        );
      }
      data.status = dto.status;
    }
    if (dto.notes !== undefined) data.notes = dto.notes;
    if (dto.customerName !== undefined) data.customerName = dto.customerName;
    if (dto.customerEmail !== undefined) data.customerEmail = dto.customerEmail;
    if (dto.customerPhone !== undefined) data.customerPhone = dto.customerPhone;
    const start = dto.startDate !== undefined ? dto.startDate : existing.startDate?.toISOString();
    const end = dto.endDate !== undefined ? dto.endDate : existing.endDate?.toISOString();
    if (start && end && dateOnly(end) < dateOnly(start)) {
      throw new BadRequestException('endDate cannot be before startDate');
    }
    if (dto.startDate !== undefined) data.startDate = new Date(dto.startDate);
    if (dto.endDate !== undefined) data.endDate = new Date(dto.endDate);

    // Conditional on the status read above: a payment or a customer cancellation
    // landing meanwhile is never overwritten (e.g. a cancelled booking revived as CONFIRMED).
    const write = (db: Prisma.TransactionClient | PrismaService) =>
      db.listingBooking.updateMany({ where: { id: safeId, status: existing.status }, data });
    const changed = () => new ConflictException('This booking changed meanwhile. Refresh and try again.');

    if (data.status === 'CANCELLED') {
      // Cancelling closes every payment attempt still open on the booking first, in the
      // section checkout opens and settles attempts under (F1): a capture can then no
      // longer pay a cancelled booking. The attempts belong to the caller's organization.
      await this.payments.closeWithOpenAttempts(
        {
          subject: 'booking',
          lockKeys: [`checkout:${safeId}`],
          attempts: { listingBookingId: safeId },
          reason: 'booking cancelled by the provider',
          actor: actor ?? undefined,
        },
        {
          verify: async (tx) => {
            const current = await tx.listingBooking.findUnique({ where: { id: safeId }, select: { status: true } });
            if (current?.status !== existing.status) throw changed();
          },
          apply: async (tx) => {
            if ((await write(tx)).count !== 1) throw changed();
          },
        },
      );
    } else if ((await write(this.prisma)).count !== 1) {
      throw changed();
    }
    const booking = await this.prisma.listingBooking.findUniqueOrThrow({ where: { id: safeId } });
    const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? '';
    const moved = day(booking.startDate) !== day(existing.startDate) || day(booking.endDate) !== day(existing.endDate);
    if (data.status || moved) {
      const dates = [day(booking.startDate), day(booking.endDate)].filter(Boolean).join(' to ');
      await this.notifications.notifyUser(existing.customerUserId, {
        actorUserId: actor?.sub,
        type: 'BOOKING_STATUS',
        title: data.status ? `Your booking is ${statusWords(booking.status)}` : 'Your booking dates changed',
        body: `"${existing.listing.name}"${dates ? `, ${dates}` : ''}.`,
        link: '/my-bookings',
        data: { listingBookingId: booking.id, reference: listingBookingReference(booking.id) },
        email: booking.status === 'CANCELLED' ? 'booking-cancelled' : data.status === 'CONFIRMED' ? 'booking-confirmed' : moved ? 'booking-changed' : undefined,
      });
    }
    return { ...booking, totalAmountCents: Number((booking as any).totalAmountCents) };
  }

  /**
   * The customer cancels their own booking. Allowed only while the provider has
   * not confirmed it and no money has moved: status PENDING, payment UNPAID, and
   * no captured or held payment. Anything else is a conversation with the
   * provider (refunds belong to the payments module).
   *
   * Checkout attempts still open on the booking — however old — are cancelled at
   * the payment provider and closed in the same serialised section (F1), so none
   * of them can be paid afterwards. One the provider can no longer cancel (it is
   * being processed, or was just paid) stops the cancellation with a 409 instead.
   */
  async cancelOwnBooking(user: Principal, id: string) {
    const safeId = requireId(id, 'Booking');
    const booking = await this.prisma.listingBooking.findFirst({
      where: { id: safeId, customerUserId: user.sub },
      include: { listing: { select: { name: true, vendor: { select: { tenantId: true } } } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.status === 'CANCELLED') throw new ConflictException('This booking is already cancelled');
    if (booking.paymentStatus !== 'UNPAID') {
      throw new ConflictException(
        `This booking is ${booking.paymentStatus === 'PARTIAL' ? 'partially paid' : booking.paymentStatus.toLowerCase()}. Contact the provider to cancel and arrange a refund.`,
      );
    }
    if (booking.status !== 'PENDING') {
      throw new ConflictException(`A ${booking.status.toLowerCase()} booking can only be cancelled by the provider. Contact them.`);
    }
    const changed = () => new ConflictException('This booking changed meanwhile. Refresh and try again.');
    // The payment rows belong to the provider organization, which row-level security
    // hides from a traveler's request. The booking above was loaded by its owner, so
    // reading and closing that one booking's attempts in the traveler-checkout scope
    // reveals nothing else.
    await withSystemScope('payments.traveler-checkout', () =>
      this.payments.closeWithOpenAttempts(
        {
          subject: 'booking',
          lockKeys: [`checkout:${booking.id}`],
          attempts: { listingBookingId: booking.id },
          reason: 'booking cancelled by the customer',
          actor: user,
        },
        {
          verify: async (tx) => {
            const current = await tx.listingBooking.findFirst({
              where: { id: booking.id, customerUserId: user.sub },
              select: { status: true, paymentStatus: true },
            });
            if (current?.status !== 'PENDING' || current.paymentStatus !== 'UNPAID') throw changed();
            // Money that moved (even money held for review) is settled with the provider, not here.
            const recorded = await tx.payment.findFirst({
              where: { listingBookingId: booking.id, status: { in: ['COMPLETED', 'PARTIALLY_REFUNDED', 'DISPUTED'] } },
              select: { id: true },
            });
            if (recorded) {
              throw new ConflictException('A payment is recorded for this booking. Contact the provider to cancel and arrange a refund.');
            }
          },
          apply: async (tx) => {
            // Conditional update: a confirmation landing meanwhile wins.
            const res = await tx.listingBooking.updateMany({
              where: { id: booking.id, customerUserId: user.sub, status: 'PENDING', paymentStatus: 'UNPAID' },
              data: { status: 'CANCELLED' },
            });
            if (res.count !== 1) throw changed();
          },
        },
      ),
    );

    await this.audit.log({
      tenantId: booking.listing.vendor.tenantId ?? undefined,
      actorId: user.sub,
      actorEmail: user.email ?? undefined,
      action: 'UPDATE',
      namespace: 'marketplace',
      resource: 'listing_booking',
      resourceId: booking.id,
      beforeState: { status: booking.status, paymentStatus: booking.paymentStatus },
      afterState: { status: 'CANCELLED', paymentStatus: booking.paymentStatus },
      metadata: { cancelledBy: 'customer' },
    });
    await this.notifications.notifyTeam(booking.listing.vendor.tenantId, 'marketplace:listing:manage', {
      actorUserId: user.sub,
      type: 'BOOKING_STATUS',
      title: 'Booking cancelled by the customer',
      body: `The booking for "${booking.listing.name}" was cancelled before confirmation.`,
      link: `/marketplace/${booking.listingId}`,
      data: { listingBookingId: booking.id },
      email: 'booking-withdrawn',
    });
    const updated = await this.prisma.listingBooking.findUniqueOrThrow({ where: { id: booking.id } });
    return { ...updated, totalAmountCents: Number(updated.totalAmountCents) };
  }

  // ── Vendors (seller profiles) ─────────────────────────────────────────────────

  async findAllVendors(type?: string, city?: string) {
    const where: Prisma.VendorWhereInput = { ...VISIBLE_VENDOR };
    if (type) {
      if (!(Object.values(TenantType) as string[]).includes(type)) throw new BadRequestException('Unknown vendor type');
      where.type = type as TenantType;
    }
    if (city) where.city = insensitive(city);
    const items = await this.prisma.vendor.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        ...PUBLIC_VENDOR_SELECT,
        _count: { select: { listings: { where: { isActive: true, status: 'PUBLISHED', ...NOT_TAKEN_DOWN } }, ratings: { where: COUNTED_RATING } } },
      },
    });
    return (await this.withOrganizations(items)).map(toPublicVendor);
  }

  async findOneVendor(id: string) {
    const vendor = await this.prisma.vendor.findFirst({
      where: { ...VISIBLE_VENDOR, id: requireId(id, 'Vendor') },
      select: {
        ...PUBLIC_VENDOR_SELECT,
        listings: { where: { isActive: true, status: 'PUBLISHED', ...NOT_TAKEN_DOWN }, orderBy: { createdAt: 'desc' } },
        _count: { select: { ratings: { where: COUNTED_RATING } } },
      },
    });
    if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
    const { listings, ...rest } = (await this.withOrganizations([vendor]))[0] as any;
    return { ...toPublicVendor(rest), listings: listings.map(toPublicListing) };
  }

  /** Every seller profile of the caller's organization, oldest (primary) first. */
  async findMyVendors(tenantId: string) {
    const items = await this.prisma.vendor.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
      select: { ...OWN_VENDOR_SELECT, _count: { select: { listings: true } } },
    });
    return (await this.withOrganizations(items)).map(toPublicVendor);
  }

  /** The organization's primary seller profile, or null when it has not created one yet. */
  async findMyVendor(tenantId: string) {
    return (await this.findMyVendors(tenantId))[0] ?? null;
  }

  async createVendor(tenantId: string, dto: CreateVendorDto) {
    // The public vendor type (HOTEL, TRANSPORT, …) maps onto the organization type the column stores.
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { type: true, email: true, country: true },
    });
    if (!tenant) throw new NotFoundException('Organization not found');
    const type = VENDOR_TYPE_TO_TENANT_TYPE[String(dto.type ?? '').toUpperCase()] ?? tenant.type;
    const vendor = await this.prisma.vendor.create({
      data: {
        name: dto.name.trim(),
        nameAr: dto.nameAr,
        type: type as TenantType,
        email: dto.email ?? tenant.email,
        phone: dto.phone,
        country: dto.country ?? tenant.country ?? 'SA',
        city: dto.city,
        website: dto.website,
        description: dto.description,
        status: 'PENDING_KYC',
        tenantId,
        kycDocuments: [],
        images: [],
      },
      select: OWN_VENDOR_SELECT,
    });
    return toPublicVendor((await this.withOrganizations([vendor]))[0]);
  }

  async updateVendor(tenantId: string, id: string, dto: UpdateVendorDto) {
    const vendor = await this.prisma.vendor.findFirst({ where: { id: requireId(id, 'Vendor'), tenantId } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    refuseNull(dto, ['name', 'type', 'email', 'country']);
    const data: Prisma.VendorUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.nameAr !== undefined) data.nameAr = dto.nameAr || null;
    if (dto.type !== undefined) {
      data.type = (VENDOR_TYPE_TO_TENANT_TYPE[dto.type] ?? vendor.type) as TenantType;
    }
    for (const key of ['email', 'phone', 'country', 'city', 'website', 'description'] as const) {
      if (dto[key] !== undefined) (data as any)[key] = dto[key];
    }
    const updated = await this.prisma.vendor.update({ where: { id: vendor.id }, data, select: OWN_VENDOR_SELECT });
    return toPublicVendor((await this.withOrganizations([updated]))[0]);
  }

  /**
   * The customer rates the seller of a booking of theirs that was completed: one rating per
   * booking, and rating it again replaces the score. The seller's score is the average of these.
   */
  async rateVendor(user: Principal, vendorId: string, dto: RateVendorDto) {
    const booking = await this.prisma.listingBooking.findFirst({
      where: {
        id: requireId(dto.bookingId, 'Booking'),
        customerUserId: user.sub,
        listing: { vendorId: requireId(vendorId, 'Vendor') },
      },
      select: { id: true, status: true, listing: { select: { vendor: { select: { tenantId: true } } } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    const sellerTenantId = booking.listing.vendor.tenantId;
    if (sellerTenantId && sellerTenantId === user.tenantId) {
      throw new ForbiddenException('You cannot rate your own organization');
    }
    if (booking.status !== 'COMPLETED') {
      throw new ConflictException('You can rate the seller once this booking is completed');
    }
    return this.prisma.$transaction(async (tx) => {
      // One at a time per seller, so that the stored score always includes every rating.
      await tx.$queryRaw`SELECT id FROM marketplace.vendors WHERE id = ${vendorId}::uuid FOR UPDATE`;
      const given = { score: dto.rating, review: dto.comment ?? null };
      const rating = await tx.vendorRating.upsert({
        where: { bookingId: booking.id },
        create: {
          ...given, vendorId, tenantId: user.tenantId, bookingId: booking.id, bookingRef: `booking:${booking.id}`, isVerified: true,
        },
        update: given,
        select: { id: true, vendorId: true, bookingId: true, score: true, review: true, createdAt: true },
      });
      const { _avg, _count } = await tx.vendorRating.aggregate({
        where: { ...COUNTED_RATING, vendorId },
        _avg: { score: true },
        _count: true,
      });
      await tx.vendor.update({ where: { id: vendorId }, data: { rating: _avg.score, ratingCount: _count } });
      return rating;
    });
  }

  // ── Quotes (an organization asks a seller for a price) ────────────────────────

  private normalizeQuote(q: any) {
    return { ...q, offeredPriceCents: q.offeredPriceCents != null ? Number(q.offeredPriceCents) : null };
  }

  /** Tells the organization that has to act on the quote, or was waiting for its outcome. */
  private announceQuote(tenantId: string | null, actorUserId: string | undefined, quoteId: string, title: string, email?: NoticeEmail) {
    return this.notifications.notifyTeam(tenantId, 'marketplace:listing:manage', {
      actorUserId, type: 'REQUEST_OFFER', title, data: { quoteId }, email,
      link: `/marketplace?tab=quotes${email === 'quote-answered' ? '&side=requested' : ''}`,
    });
  }

  async requestQuote(tenantId: string, dto: CreateQuoteDto, actorUserId?: string) {
    const listing = await this.prisma.listing.findFirst({
      where: { ...PUBLIC_LISTING, id: requireId(dto.listingId, 'Listing') },
      select: { id: true, name: true, vendorId: true, currency: true, vendor: { select: { tenantId: true } } },
    });
    if (!listing || (dto.vendorId && dto.vendorId !== listing.vendorId)) {
      throw new NotFoundException('Listing not found for this vendor');
    }
    if (listing.vendor.tenantId === tenantId) {
      throw new ForbiddenException('You cannot request a quote from your own organization');
    }
    const legacyDates = dto.requestedDates ?? {};
    const startDate = dto.startDate ?? (typeof legacyDates.from === 'string' ? legacyDates.from : undefined);
    const endDate = dto.endDate ?? (typeof legacyDates.to === 'string' ? legacyDates.to : undefined);
    if (startDate && endDate && dateOnly(endDate) < dateOnly(startDate)) {
      throw new BadRequestException('endDate cannot be before startDate');
    }
    const requirements: Record<string, unknown> = {};
    if (dto.requirements?.trim()) requirements.text = dto.requirements.trim();
    if (dto.requestedPax != null) requirements.pax = dto.requestedPax;
    if (startDate) requirements.startDate = dateOnly(startDate);
    if (endDate) requirements.endDate = dateOnly(endDate);
    const quote = await this.prisma.quote.create({
      data: {
        tenantId,
        vendorId: listing.vendorId,
        listingId: listing.id,
        status: 'PENDING',
        requirements: requirements as Prisma.InputJsonObject,
        currency: listing.currency,
      },
    });
    await this.announceQuote(listing.vendor.tenantId, actorUserId, quote.id, `New quote request for "${listing.name}"`, 'quote-requested');
    return this.normalizeQuote(quote);
  }

  createQuote = this.requestQuote.bind(this);

  /** Quotes the caller's organization has asked for. */
  async findMyQuotes(tenantId: string) {
    const items = await this.prisma.quote.findMany({
      where: { tenantId },
      orderBy: { requestedAt: 'desc' },
      include: {
        vendor: { select: { id: true, name: true, city: true, tenantId: true } },
        listing: { select: { id: true, name: true, type: true } },
      },
    });
    return (await this.withSellers(items)).map((q) => {
      const { tenantId: _tenantId, ...vendor } = q.vendor;
      return this.normalizeQuote({ ...q, vendor });
    });
  }

  /** Quotes other organizations have asked the caller's seller profiles for. */
  async findIncomingQuotes(tenantId: string) {
    const items = await this.prisma.quote.findMany({
      where: { vendor: { tenantId } },
      orderBy: { requestedAt: 'desc' },
      include: {
        vendor: { select: { id: true, name: true } },
        listing: { select: { id: true, name: true, type: true } },
      },
    });
    const requesters = await this.prisma.tenant.findMany({
      where: { id: { in: [...new Set(items.map((q) => q.tenantId))] } },
      select: { id: true, name: true },
    });
    const names = new Map(requesters.map((t) => [t.id, t.name]));
    return items.map((q) => ({ ...this.normalizeQuote(q), requesterName: names.get(q.tenantId) ?? null }));
  }

  /** Only the quoted vendor's organization may respond, and only while the quote is open. */
  async respondToQuote(tenantId: string, id: string, dto: RespondQuoteDto, actorUserId?: string) {
    const safeId = requireId(id, 'Quote');
    if (!tenantId) throw new NotFoundException('Quote not found');
    const quote = await this.prisma.quote.findFirst({ where: { id: safeId, vendor: { tenantId } }, include: QUOTE_PARTIES });
    if (!quote) throw new NotFoundException('Quote not found');
    if (!['PENDING', 'OFFERED'].includes(quote.status)) {
      throw new ConflictException(`Quote is already ${quote.status.toLowerCase()}`);
    }
    const cents =
      dto.offeredPriceCents != null
        ? BigInt(dto.offeredPriceCents)
        : dto.quotedPrice != null
          ? BigInt(Math.round(Number(dto.quotedPrice) * 100))
          : null;
    if (cents == null || cents <= 0n) throw new BadRequestException('Enter a price greater than zero');
    if (dto.validUntil && new Date(dto.validUntil).getTime() <= Date.now()) {
      throw new BadRequestException('The valid until date has already passed');
    }
    // Only while it is open: the requester may have accepted or declined a moment ago.
    const priced = await this.prisma.quote.updateMany({
      where: { id: safeId, status: { in: ['PENDING', 'OFFERED'] } },
      data: {
        status: 'OFFERED',
        offeredPriceCents: cents,
        currency: dto.currency ?? undefined,
        // Part of the price: left out, the new price has no end date, not the old one's.
        validUntil: dto.validUntil ? new Date(dto.validUntil) : null,
        notes: dto.notes,
        respondedAt: new Date(),
      },
    });
    if (priced.count !== 1) throw new ConflictException('This quote was answered meanwhile, so its price can no longer change');
    await this.announceQuote(quote.tenantId, actorUserId, safeId,
      quote.status === 'OFFERED' ? `${quote.vendor.name} changed the price of your quote` : `You received a quote from ${quote.vendor.name}`, 'quote-answered');
    return this.normalizeQuote(await this.prisma.quote.findUniqueOrThrow({ where: { id: safeId } }));
  }

  /** Only the requesting organization may accept, and only an offered, unexpired quote. */
  async acceptQuote(tenantId: string, id: string, dto: AcceptQuoteDto = {}, actorUserId?: string) {
    const safeId = requireId(id, 'Quote');
    if (!tenantId) throw new NotFoundException('Quote not found');
    const quote = await this.prisma.quote.findFirst({ where: { id: safeId, tenantId }, include: QUOTE_PARTIES });
    if (!quote) throw new NotFoundException('Quote not found');
    if (quote.status !== 'OFFERED') throw new ConflictException('Only an offered quote can be accepted');
    if (dto.offeredPriceCents != null && BigInt(dto.offeredPriceCents) !== quote.offeredPriceCents) {
      throw new ConflictException('The seller changed the price. Check the new one before you accept it.');
    }
    if (quote.validUntil && quote.validUntil.getTime() < Date.now()) {
      throw new ConflictException('This quote has expired');
    }
    const res = await this.prisma.quote.updateMany({
      // The same price as read above, and as the requester saw it: never one changed meanwhile.
      where: { id: safeId, tenantId, status: 'OFFERED', offeredPriceCents: quote.offeredPriceCents },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    if (res.count !== 1) throw new ConflictException('The price or status changed. Refresh to see it.');
    await this.announceQuote(quote.vendor.tenantId, actorUserId, safeId, 'Your quote was accepted', 'quote-accepted');
    return this.normalizeQuote(await this.prisma.quote.findUniqueOrThrow({ where: { id: safeId } }));
  }

  /** The requesting organization declines (or withdraws) a quote that is still open. */
  async rejectQuote(tenantId: string, id: string, actorUserId?: string) {
    const safeId = requireId(id, 'Quote');
    if (!tenantId) throw new NotFoundException('Quote not found');
    const quote = await this.prisma.quote.findFirst({ where: { id: safeId, tenantId }, include: QUOTE_PARTIES });
    if (!quote) throw new NotFoundException('Quote not found');
    const res = await this.prisma.quote.updateMany({
      where: { id: safeId, tenantId, status: { in: ['PENDING', 'OFFERED'] } },
      data: { status: 'REJECTED', rejectedAt: new Date() },
    });
    if (res.count !== 1) throw new ConflictException(`Quote is already ${quote.status.toLowerCase()}`);
    const title = quote.status === 'PENDING' ? 'A quote request was withdrawn' : 'Your quote was not accepted';
    await this.announceQuote(quote.vendor.tenantId, actorUserId, safeId, title);
    return this.normalizeQuote(await this.prisma.quote.findUniqueOrThrow({ where: { id: safeId } }));
  }
}
