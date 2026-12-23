import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemScoped } from '../../prisma/db-context';
import type { Principal } from '../auth/principal';
import { displayName } from '../pilgrims/account-links/link-rules';
import { SHOWN_INVOICE, soleTravelerBookings } from './invoice-access';
import { presentInvoice, presentInvoiceSummary, TravelerInvoiceSummary, TravelerInvoiceView } from './traveler-invoice.presenter';
import { TravelerLinksService } from './traveler-links.service';

const SUMMARY = {
  id: true, tenantId: true, pilgrimId: true, bookingId: true, invoiceRef: true, status: true, currency: true,
  issuedToName: true, issuedAt: true, dueAt: true, paidAt: true,
  subtotalCents: true, taxCents: true, discountCents: true, totalCents: true, paidCents: true,
} satisfies Prisma.InvoiceSelect;

/** One traveler record the caller is linked to, and the bookings whose unnamed invoice is theirs. */
interface Mine {
  tenantId: string;
  pilgrimId: string;
  organizationName: string;
  travelerName: string;
  bookingIds: string[];
}

/**
 * The invoices organizations issued to the caller, read only. Which ones those are is decided
 * in invoice-access.ts; both reads below go through `mine`, so a guessed id finds nothing.
 */
// R05: system-scoped — the records live in the operator organization; every query
// below is pinned to an ACTIVE link's organization and pilgrim.
@Injectable()
export class TravelerInvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly links: TravelerLinksService,
  ) {}

  private async mine(principal: Principal): Promise<Mine[]> {
    const active = await this.links.activeLinks(principal);
    return Promise.all(
      active.map(async ({ link, organizationName }) => ({
        tenantId: link.tenantId,
        pilgrimId: link.pilgrimId,
        organizationName,
        travelerName: displayName(link.pilgrim.firstNameEn, link.pilgrim.lastNameEn),
        bookingIds: (
          await this.prisma.booking.findMany({
            where: soleTravelerBookings(link.tenantId, link.pilgrimId),
            select: { id: true },
          })
        ).map((b) => b.id),
      })),
    );
  }

  private where(mine: Mine[]): Prisma.InvoiceWhereInput {
    return {
      ...SHOWN_INVOICE,
      OR: mine.map(({ tenantId, pilgrimId, bookingIds }) => ({
        tenantId,
        OR: [{ pilgrimId }, { pilgrimId: null, bookingId: { in: bookingIds } }],
      })),
    };
  }

  private static owner(mine: Mine[], inv: { tenantId: string; pilgrimId: string | null; bookingId: string | null }): Mine {
    return mine.find((m) =>
      m.tenantId === inv.tenantId &&
      (inv.pilgrimId ? inv.pilgrimId === m.pilgrimId : !!inv.bookingId && m.bookingIds.includes(inv.bookingId)))!;
  }

  @SystemScoped('travelers.linked-records')
  async list(principal: Principal, query: { page?: number; limit?: number }) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const mine = await this.mine(principal);
    // Without a link there is nothing to look for (and Prisma reads an empty OR as "no rows").
    if (!mine.length) return { items: [] as TravelerInvoiceSummary[], total: 0, page, limit, totalPages: 0 };
    const where = this.where(mine);
    const [rows, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        select: SUMMARY,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.invoice.count({ where }),
    ]);
    const items = rows.map((inv) => {
      const owner = TravelerInvoicesService.owner(mine, inv);
      return presentInvoiceSummary(inv, owner.organizationName, owner.travelerName);
    });
    return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /** One of the caller's invoices. Anything else, whatever the reason, is simply not found. */
  @SystemScoped('travelers.linked-records')
  async get(principal: Principal, id: string): Promise<TravelerInvoiceView> {
    const mine = await this.mine(principal);
    const inv = mine.length
      ? await this.prisma.invoice.findFirst({ where: { AND: [{ id }, this.where(mine)] }, select: { ...SUMMARY, lineItems: true } })
      : null;
    if (!inv) throw new NotFoundException('Invoice not found');
    const owner = TravelerInvoicesService.owner(mine, inv);
    const [issuer, booking] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({
        where: { id: inv.tenantId },
        select: { name: true, nameAr: true, licenseNumber: true, email: true, phone: true, website: true },
      }),
      // Named only when the traveler is on it, as on their trip.
      inv.bookingId
        ? this.prisma.booking.findFirst({
            where: { id: inv.bookingId, tenantId: inv.tenantId, pilgrims: { some: { pilgrimId: owner.pilgrimId, tenantId: inv.tenantId } } },
            select: { bookingRef: true },
          })
        : null,
    ]);
    return presentInvoice(inv, issuer, owner.travelerName, booking?.bookingRef ?? null);
  }
}
