import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { GroupsService } from './groups/groups.service';
import { BookingsService } from './bookings/bookings.service';
import { TransportService } from './transport/transport.service';

describe('mutation result integrity', () => {
  it('does not claim a group member was removed when no membership exists', async () => {
    const service = new GroupsService({} as never, {} as never, {} as never);
    vi.spyOn(service as any, 'manageGroup').mockResolvedValue({ id: 'group' });
    vi.spyOn(service as any, 'deleteMembership').mockResolvedValue(false);

    await expect(service.removeMember('tenant', 'group', 'user')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('does not claim a pilgrim was detached when no booking link exists', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      booking: { findFirst: vi.fn().mockResolvedValue({ id: 'booking', pilgrims: [] }) },
      bookingPilgrim: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = { ...tx, $transaction: vi.fn((work: (client: typeof tx) => unknown) => work(tx)) };
    const service = new BookingsService(prisma as never, {} as never, {} as never, {} as never);
    vi.spyOn(service, 'findOne').mockResolvedValue({ id: 'booking' } as never);

    await expect(
      service.removePilgrim(
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
        '33333333-3333-4333-8333-333333333333',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not claim a driver was unassigned when no assignment exists', async () => {
    const prisma = { vehicleDriver: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) } };
    const service = new TransportService(prisma as never);
    vi.spyOn(service, 'findVehicleById').mockResolvedValue({ id: 'vehicle' } as never);

    await expect(
      service.unassignDriver(
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
        '33333333-3333-4333-8333-333333333333',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
