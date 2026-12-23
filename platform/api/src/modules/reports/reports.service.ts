import { Injectable } from '@nestjs/common';
import { BookingStatus, PilgrimStatus, VisaStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { toCsv } from '../../common/csv';
import { saudiMonths } from '../../common/saudi-time';
import { invoiceTotals } from '../finance/invoice-totals';

/** Bookings past the draft stage and not called off. */
const LIVE_BOOKING_STATUSES: BookingStatus[] = ['CONFIRMED', 'PARTIALLY_PAID', 'FULLY_PAID', 'VISA_PROCESSING', 'TRAVELING'];
const OPEN_TRIP_STATUSES = ['DRAFT', 'SCHEDULED', 'CONFIRMED', 'IN_PROGRESS'];

const zeroes = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<string, number>;

@Injectable()
export class ReportsService {
  constructor(private prisma: PrismaService) {}

  private async getOperationalOverview(tenantId: string) {
    const [totalPilgrims, activePilgrims, inKingdomCount, confirmedBookings, hotelCount, vehicleCount, openVisaCases] = await Promise.all([
      this.prisma.pilgrim.count({ where: { tenantId, deletedAt: null } }),
      this.prisma.pilgrim.count({
        where: { tenantId, deletedAt: null, status: { in: ['BOOKED', 'VISA_PENDING', 'VISA_APPROVED', 'TRAVELING', 'IN_KINGDOM'] } },
      }),
      // FIX-07: literal "in kingdom" count — matches the CRM IN_KINGDOM filter so
      // the dashboard tile and CRM view never contradict each other.
      this.prisma.pilgrim.count({ where: { tenantId, deletedAt: null, status: 'IN_KINGDOM' } }),
      this.prisma.booking.count({ where: { tenantId, status: { in: LIVE_BOOKING_STATUSES } } }),
      this.prisma.hotel.count({ where: { tenantId } }),
      this.prisma.vehicle.count({ where: { tenantId, isActive: true } }),
      this.prisma.visaApplication.count({ where: { tenantId, status: { in: ['NOT_STARTED', 'DOCUMENTS_COLLECTING', 'SUBMITTED', 'UNDER_REVIEW'] } } }),
    ]);
    return { totalPilgrims, activePilgrims, inKingdomCount, confirmedBookings, hotelCount, vehicleCount, openVisaCases };
  }

  async getOverview(tenantId: string, opts: { includeFinance: boolean }) {
    const base = await this.getOperationalOverview(tenantId);
    if (!opts.includeFinance) {
      // Operational report only: money figures need finance:report:read.
      return { ...base, financeIncluded: false, revenuePaidCents: null, revenueOutstandingCents: null };
    }
    const [main, ...others] = await invoiceTotals(this.prisma, { tenantId });
    return {
      ...base,
      financeIncluded: true,
      currency: main.currency,
      revenuePaidCents: main.collectedCents,
      revenueOutstandingCents: main.outstandingCents,
      otherCurrencies: others,
    };
  }

  async getPilgrimAnalytics(tenantId: string) {
    const [statusRows, genderRows] = await Promise.all([
      this.prisma.pilgrim.groupBy({ by: ['status'], where: { tenantId, deletedAt: null }, _count: true }),
      this.prisma.pilgrim.groupBy({ by: ['gender'], where: { tenantId, deletedAt: null }, _count: true }),
    ]);
    const byStatus = zeroes(Object.values(PilgrimStatus));
    statusRows.forEach((r) => { byStatus[r.status] = r._count; });
    const byGender = zeroes(['MALE', 'FEMALE']);
    genderRows.forEach((r) => { if (r.gender) byGender[r.gender] = r._count; });
    return { total: Object.values(byStatus).reduce((a, b) => a + b, 0), byStatus, byGender };
  }

  async getBookingAnalytics(tenantId: string) {
    const rows = await this.prisma.booking.groupBy({ by: ['status'], where: { tenantId }, _count: true });
    const byStatus = zeroes(Object.values(BookingStatus));
    rows.forEach((r) => { byStatus[r.status] = r._count; });
    const months = await Promise.all(
      saudiMonths(6).map(async ({ month, start, end }) => ({
        month,
        count: await this.prisma.booking.count({ where: { tenantId, createdAt: { gte: start, lt: end } } }),
      })),
    );
    return { total: Object.values(byStatus).reduce((a, b) => a + b, 0), byStatus, monthlyTrend: months };
  }

  /**
   * Hotel figures for both sides of the market: a hotel company's own rooms and
   * guest bookings, and an operator's contracted allotments (rooms bought / placed).
   */
  async getHotelAnalytics(tenantId: string) {
    const [totalHotels, rooms, bookingRows, allotments] = await Promise.all([
      this.prisma.hotel.count({ where: { tenantId } }),
      this.prisma.room.groupBy({ by: ['status'], where: { tenantId, status: { not: 'INACTIVE' } }, _count: true }),
      this.prisma.hotelBooking.groupBy({ by: ['status'], where: { tenantId }, _count: true }),
      this.prisma.allotment.aggregate({ where: { tenantId }, _sum: { totalRooms: true, bookedRooms: true }, _count: true }),
    ]);
    const roomsByStatus = zeroes(['AVAILABLE', 'OCCUPIED', 'MAINTENANCE']);
    rooms.forEach((r) => { roomsByStatus[r.status] = r._count; });
    const roomTotal = Object.values(roomsByStatus).reduce((a, b) => a + b, 0);
    const bookingsByStatus = zeroes(['PENDING', 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED', 'CANCELLED']);
    bookingRows.forEach((r) => { bookingsByStatus[r.status] = r._count; });
    const contracted = allotments._sum.totalRooms ?? 0;
    const placed = allotments._sum.bookedRooms ?? 0;
    return {
      totalHotels,
      rooms: { total: roomTotal, byStatus: roomsByStatus, occupancyRate: roomTotal ? Math.round((roomsByStatus.OCCUPIED / roomTotal) * 100) : 0 },
      bookings: { total: Object.values(bookingsByStatus).reduce((a, b) => a + b, 0), byStatus: bookingsByStatus },
      allotments: { contracts: allotments._count, totalRooms: contracted, bookedRooms: placed, availableRooms: Math.max(0, contracted - placed) },
      // Kept for existing consumers: contracted inventory.
      totalRooms: contracted,
      bookedRooms: placed,
      availableRooms: Math.max(0, contracted - placed),
    };
  }

  async getVisaAnalytics(tenantId: string) {
    const rows = await this.prisma.visaApplication.groupBy({ by: ['status'], where: { tenantId }, _count: true });
    const byStatus = zeroes(Object.values(VisaStatus));
    rows.forEach((r) => { byStatus[r.status] = r._count; });
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const decided = byStatus.APPROVED + byStatus.REJECTED;
    return {
      byStatus,
      total,
      decided,
      /** Percentage (0–100, one decimal) of decided applications that were approved. */
      successRate: decided > 0 ? Math.round((byStatus.APPROVED / decided) * 1000) / 10 : 0,
    };
  }

  async getTransportAnalytics(tenantId: string) {
    const now = new Date();
    const in30 = new Date(now.getTime() + 30 * 86_400_000);
    const [vehicleRows, activeVehicles, tripRows, upcoming, seats] = await Promise.all([
      this.prisma.vehicle.groupBy({ by: ['status'], where: { tenantId }, _count: true }),
      this.prisma.vehicle.count({ where: { tenantId, isActive: true, status: { not: 'INACTIVE' } } }),
      this.prisma.transportAssignment.groupBy({ by: ['status'], where: { tenantId }, _count: true, _sum: { passengerCount: true } }),
      this.prisma.transportAssignment.count({ where: { tenantId, status: { in: OPEN_TRIP_STATUSES }, scheduledAt: { gte: now, lte: in30 } } }),
      this.prisma.transportRoute.aggregate({
        where: { tenantId, status: { in: ['ACTIVE', 'FULLY_BOOKED'] }, totalSeats: { not: null } },
        _sum: { totalSeats: true, bookedSeats: true },
      }),
    ]);
    const vehiclesByStatus = zeroes(['AVAILABLE', 'BOOKED', 'IN_SERVICE', 'UNDER_MAINTENANCE', 'INACTIVE']);
    vehicleRows.forEach((r) => { vehiclesByStatus[r.status] = r._count; });
    const tripsByStatus = zeroes(['DRAFT', 'SCHEDULED', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
    let passengersCarried = 0;
    tripRows.forEach((r) => {
      tripsByStatus[r.status] = r._count;
      if (r.status === 'COMPLETED') passengersCarried = r._sum.passengerCount ?? 0;
    });
    const offered = seats._sum.totalSeats ?? 0;
    const sold = seats._sum.bookedSeats ?? 0;
    return {
      vehicles: { total: Object.values(vehiclesByStatus).reduce((a, b) => a + b, 0), active: activeVehicles, byStatus: vehiclesByStatus },
      trips: { total: Object.values(tripsByStatus).reduce((a, b) => a + b, 0), byStatus: tripsByStatus, next30Days: upcoming, passengersCarried },
      seats: { offered, sold, utilizationRate: offered ? Math.round((sold / offered) * 100) : 0 },
    };
  }

  /** Customer invoices in the organization's leading currency, and every other currency beside it. */
  async getFinanceAnalytics(tenantId: string) {
    const [main, ...others] = await invoiceTotals(this.prisma, { tenantId });
    return {
      currency: main.currency,
      paid: { amountCents: main.paidCents, count: main.paidCount },
      outstanding: { amountCents: main.outstandingCents, count: main.outstandingCount },
      draft: { amountCents: main.draftCents, count: main.draftCount },
      collectedCents: main.collectedCents,
      otherCurrencies: others,
    };
  }

  /** One CSV (Section, Metric, Value, Currency) of every section the caller may read. Amounts are in major units. */
  async exportCsv(tenantId: string, opts: { includeFinance: boolean }) {
    const sections: [string, unknown][] = [
      ['Overview', await this.getOperationalOverview(tenantId)],
      ['Travelers', await this.getPilgrimAnalytics(tenantId)],
      ['Bookings', await this.getBookingAnalytics(tenantId)],
      ['Hotels', await this.getHotelAnalytics(tenantId)],
      ['Visa', await this.getVisaAnalytics(tenantId)],
      ['Transport', await this.getTransportAnalytics(tenantId)],
    ];
    const rows: string[][] = [['Section', 'Metric', 'Value', 'Currency']];
    const walk = (section: string, value: unknown, prefix: string) => {
      if (Array.isArray(value)) {
        value.forEach((item: any) => {
          if (item && typeof item === 'object' && 'month' in item) rows.push([section, `${prefix}${item.month}`, String(item.count ?? ''), '']);
        });
        return;
      }
      if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) walk(section, v, `${prefix}${k}.`);
        return;
      }
      if (value === null || value === undefined) return;
      rows.push([section, prefix.slice(0, -1), String(value), '']);
    };
    for (const [section, data] of sections) walk(section, data, '');
    for (const t of opts.includeFinance ? await invoiceTotals(this.prisma, { tenantId }) : []) {
      const money = (metric: string, cents: number) => rows.push(['Finance', metric, (cents / 100).toFixed(2), t.currency]);
      const count = (metric: string, value: number) => rows.push(['Finance', metric, String(value), t.currency]);
      money('Collected on invoices', t.collectedCents);
      money('Invoices paid in full', t.paidCents);
      count('Number of invoices paid in full', t.paidCount);
      money('Still owed', t.outstandingCents);
      count('Open invoices', t.outstandingCount);
      money('Drafts', t.draftCents);
      count('Number of drafts', t.draftCount);
    }
    return toCsv(rows);
  }
}
