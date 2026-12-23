import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * The business rules when things happen at the same moment or in an awkward order: the last
 * place, changes while somebody is booking, less capacity than is booked, one vehicle or driver
 * wanted twice, moves that must be refused, Saudi dates, and two people editing one record.
 *
 * A race is run several times on fresh records, because one round can pass by luck.
 */

type Method = 'get' | 'post' | 'put' | 'delete';
const ROUNDS = 5;
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const at = (days: number, hour: number) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

describe('business rules at the same moment and in an awkward order', () => {
  let ctx: TestContext;
  let w: World;

  const call = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    return body !== undefined ? await req.send(body) : await req;
  };
  const ok = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const res = await call(a, method, path, body);
    if (res.status >= 300) throw new Error(`${a.email} ${method.toUpperCase()} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body?.data ?? res.body;
  };
  const refused = async (a: Actor, method: Method, path: string, body: Record<string, unknown>, words: RegExp, status = 409) => {
    const res = await call(a, method, path, body);
    expect([res.status, JSON.stringify(res.body)]).toEqual([status, expect.stringMatching(words)]);
  };
  const codes = (results: { status: number }[]) => results.map((r) => (r.status < 300 ? 200 : r.status)).sort();
  const rounds = async (one: (round: number) => Promise<void>) => {
    for (let i = 0; i < ROUNDS; i++) await one(i);
  };

  const newPackage = (maxCapacity: number) =>
    ok(w.opA, 'post', '/packages', { name: `Package ${uniq()}`, type: 'UMRAH', priceAdult: 100, maxCapacity });
  const newPilgrim = () =>
    ok(w.opA, 'post', '/pilgrims', { firstName: 'Race', lastName: uniq(), nationality: 'PK' });
  const newBooking = (body: Record<string, unknown> = {}) => ok(w.opA, 'post', '/bookings', body);
  const newGroup = (maxCapacity: number, extra: Record<string, unknown> = {}) =>
    ok(w.opA, 'post', '/groups', { name: `Group ${uniq()}`, maxCapacity, ...extra });

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());

  describe('package seats', () => {
    it('gives the last seat to one of two bookings made together', () => rounds(async () => {
      const pkg = await newPackage(1);
      const both = await Promise.all([1, 2].map(() => call(w.opA, 'post', '/bookings', { packageId: pkg.id })));
      expect(codes(both)).toEqual([200, 409]);
    }));

    it('counts the people in a booking, however they were added, and frees them when it is cancelled', async () => {
      const pkg = await newPackage(5);
      const family = await newBooking({ packageId: pkg.id, paxAdult: 3, paxChild: 1 });
      await refused(w.opA, 'post', '/bookings', { packageId: pkg.id, paxAdult: 2 }, /1 seat left/);
      const single = await newBooking({ packageId: pkg.id, pilgrimId: (await newPilgrim()).id });
      expect((await ok(w.opA, 'get', `/packages/${pkg.id}`)).bookedCount).toBe(5);

      // Naming people the booking already counts takes no more seats; one more person does.
      await ok(w.opA, 'post', `/bookings/${family.id}/pilgrims`, { pilgrimId: (await newPilgrim()).id });
      await refused(w.opA, 'post', `/bookings/${single.id}/pilgrims`, { pilgrimId: (await newPilgrim()).id }, /seats? left/);
      const other = await newBooking({ paxAdult: 1 });
      await refused(w.opA, 'put', `/bookings/${other.id}/assign-package`, { packageId: pkg.id }, /seats? left/);

      await ok(w.opA, 'post', `/bookings/${family.id}/cancel`, { reason: 'changed plans' });
      await ok(w.opA, 'put', `/bookings/${other.id}/assign-package`, { packageId: pkg.id });
      expect((await ok(w.opA, 'get', `/packages/${pkg.id}`)).bookedCount).toBe(2);
    });

    it('frees the seat of a traveler who drops out, and takes no more seats than are left', async () => {
      const pkg = await newPackage(3);
      const people = [await newPilgrim(), await newPilgrim()];
      const b = await newBooking({ packageId: pkg.id, paxAdult: 3, pilgrimIds: people.map((p) => p.id) });
      await refused(w.opA, 'put', `/bookings/${b.id}`, { travelerCount: 1 }, /2 travelers are listed/);
      await refused(w.opA, 'put', `/bookings/${b.id}`, { travelerCount: 4 }, /./);
      await ok(w.opA, 'put', `/bookings/${b.id}`, { travelerCount: 2 });
      await newBooking({ packageId: pkg.id });
      await refused(w.opA, 'put', `/bookings/${b.id}`, { travelerCount: 3 }, /./);
      await ok(w.opA, 'post', `/bookings/${b.id}/cancel`, {});
      await refused(w.opA, 'put', `/bookings/${b.id}`, { travelerCount: 3 }, /./);
    });

    it('does not go below the seats already booked, also while somebody is booking', async () => {
      const pkg = await newPackage(4);
      await newBooking({ packageId: pkg.id, paxAdult: 3 });
      await refused(w.opA, 'put', `/packages/${pkg.id}`, { maxCapacity: 2 }, /3/);
      await ok(w.opA, 'put', `/packages/${pkg.id}`, { maxCapacity: 3 });
      await rounds(async () => {
        const p = await newPackage(2);
        await newBooking({ packageId: p.id });
        const both = await Promise.all([
          call(w.opA, 'post', '/bookings', { packageId: p.id }),
          call(w.opA, 'put', `/packages/${p.id}`, { maxCapacity: 1 }),
        ]);
        expect(codes(both)).toEqual([200, 409]);
      });
    });
  });

  describe('bookings', () => {
    it('a booking cancelled while it is being changed keeps no late change', () => rounds(async () => {
      const pkg = await newPackage(9);
      const b = await newBooking({ departureDate: day(30), returnDate: day(40) });
      const [cancelled, moved, placed] = await Promise.all([
        call(w.opA, 'post', `/bookings/${b.id}/cancel`, {}),
        call(w.opA, 'put', `/bookings/${b.id}`, { departureDate: day(31) }),
        call(w.opA, 'put', `/bookings/${b.id}/assign-package`, { packageId: pkg.id }),
      ]);
      expect(cancelled.status).toBeLessThan(300);
      const row = await ctx.prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
      expect(row.status).toBe('CANCELLED');
      for (const res of [moved, placed]) expect([200, 409]).toContain(res.status);
      expect(row.departureDate!.toISOString().slice(0, 10)).toBe(moved.status === 200 ? day(31) : day(30));
      expect(row.packageId).toBe(placed.status === 200 ? pkg.id : null);
    }));
  });

  describe('group places', () => {
    it('gives the last place to one of two bookings, and none in a full or finished group', async () => {
      await rounds(async () => {
        const g = await newGroup(1);
        const [one, two] = [await newBooking(), await newBooking()];
        const both = await Promise.all([one, two].map((b) => call(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: g.id })));
        expect(codes(both)).toEqual([200, 409]);
        expect((await ctx.prisma.tripGroup.findUniqueOrThrow({ where: { id: g.id } })).enrolledCount).toBe(1);
      });
      const full = await newGroup(1);
      await ok(w.opA, 'post', `/groups/${full.id}/members`, { userId: w.staffA.id });
      await refused(w.opA, 'post', `/groups/${full.id}/members`, { userId: w.financeA.id }, /full/);
      const over = await newGroup(5, { status: 'COMPLETED' });
      await refused(w.opA, 'put', `/bookings/${(await newBooking()).id}/assign-group`, { groupId: over.id }, /over or cancelled/);
    });

    it('does not go below the places taken, also while somebody is joining', async () => {
      const g = await newGroup(3);
      for (const b of [await newBooking(), await newBooking()]) await ok(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: g.id });
      await refused(w.opA, 'put', `/groups/${g.id}`, { maxCapacity: 1 }, /2/);
      await ok(w.opA, 'put', `/groups/${g.id}`, { maxCapacity: 2 });
      await rounds(async () => {
        const p = await newGroup(1, { visibility: 'PUBLIC' });
        await ok(w.opA, 'put', `/groups/${p.id}`, { maxCapacity: 2 });
        await ok(w.travelerA, 'post', `/groups/${p.id}/join`, {});
        const both = await Promise.all([
          call(w.travelerB, 'post', `/groups/${p.id}/join`, {}),
          call(w.opA, 'put', `/groups/${p.id}`, { maxCapacity: 1 }),
        ]);
        expect(codes(both)).toEqual([200, 409]);
      });
    });
  });

  describe('hotel rooms', () => {
    let hotel: any;
    const newRoom = (extra: Record<string, unknown> = {}) =>
      ok(w.hotelA, 'post', `/hotels/${hotel.id}/rooms`, { roomNumber: `R${uniq()}`, capacity: 3, ...extra });
    const stay = (room: any, from: number, to: number, extra: Record<string, unknown> = {}) =>
      ({ hotelId: hotel.id, roomId: room.id, guestName: 'Guest', checkIn: day(from), checkOut: day(to), status: 'CONFIRMED', ...extra });

    beforeAll(async () => {
      hotel = await ok(w.hotelA, 'post', '/hotels', { name: `Race hotel ${uniq()}`, city: 'MAKKAH' });
    });

    it('gives a room to one of two overlapping stays, and lets one guest leave as the next arrives', async () => {
      await rounds(async () => {
        const room = await newRoom();
        const both = await Promise.all([
          call(w.hotelA, 'post', '/hotels/bookings', stay(room, 10, 13)),
          call(w.hotelA, 'post', '/hotels/bookings', stay(room, 12, 15)),
        ]);
        expect(codes(both)).toEqual([200, 409]);
      });
      const room = await newRoom();
      await ok(w.hotelA, 'post', '/hotels/bookings', stay(room, 10, 13));
      await ok(w.hotelA, 'post', '/hotels/bookings', stay(room, 13, 15));
    });

    it('never archives a room or hotel that is being booked', () => rounds(async () => {
      const room = await newRoom();
      const both = await Promise.all([
        call(w.hotelA, 'post', '/hotels/bookings', stay(room, 10, 13)),
        call(w.hotelA, 'delete', `/hotels/rooms/${room.id}`),
      ]);
      expect(codes(both)).toEqual([200, 409]);

      const other = await ok(w.hotelA, 'post', '/hotels', { name: `Closing ${uniq()}`, city: 'MAKKAH' });
      const closing = await Promise.all([
        call(w.hotelA, 'post', '/hotels/bookings', { ...stay(room, 10, 13), hotelId: other.id, roomId: undefined }),
        call(w.hotelA, 'delete', `/hotels/${other.id}`),
      ]);
      expect(codes(closing)).toEqual([200, 409]);
    }));

    it('keeps enough beds for the guests already booked', async () => {
      const room = await newRoom();
      const b = await ok(w.hotelA, 'post', '/hotels/bookings', stay(room, 10, 13, { guests: 3 }));
      await refused(w.hotelA, 'put', `/hotels/rooms/${room.id}`, { capacity: 2 }, /3 guests/);
      await ok(w.hotelA, 'put', `/hotels/bookings/${b.id}`, { status: 'CANCELLED' });
      await ok(w.hotelA, 'put', `/hotels/rooms/${room.id}`, { capacity: 2 });
    });

    it('saves a note on an old stay whose room is recorded as too small, sent with the whole form', async () => {
      const room = await newRoom();
      const b = await ok(w.hotelA, 'post', '/hotels/bookings', stay(room, 10, 13, { guests: 3 }));
      await ctx.prisma.room.update({ where: { id: room.id }, data: { capacity: 2 } });
      const form = { roomId: room.id, checkIn: day(10), checkOut: day(13), guests: 3 };
      await ok(w.hotelA, 'put', `/hotels/bookings/${b.id}`, { ...form, notes: 'Late arrival' });
      await refused(w.hotelA, 'put', `/hotels/bookings/${b.id}`, { ...form, checkOut: day(14) }, /./, 400);
    });

    it('checks nobody in while the last guest is still in the room', async () => {
      const room = await newRoom();
      const first = await ok(w.hotelA, 'post', '/hotels/bookings', stay(room, 0, 2));
      const next = await ok(w.hotelA, 'post', '/hotels/bookings', stay(room, 2, 4));
      await ok(w.hotelA, 'put', `/hotels/bookings/${first.id}`, { status: 'CHECKED_IN' });
      await refused(w.hotelA, 'put', `/hotels/bookings/${next.id}`, { status: 'CHECKED_IN' }, /check them out first/);
      await ok(w.hotelA, 'put', `/hotels/bookings/${first.id}`, { status: 'CHECKED_OUT' });
      await ok(w.hotelA, 'put', `/hotels/bookings/${next.id}`, { status: 'CHECKED_IN' });
    });

    it('creates a room number once when it is submitted twice together', () => rounds(async () => {
      const roomNumber = `D${uniq()}`;
      const both = await Promise.all([1, 2].map(() => call(w.hotelA, 'post', `/hotels/${hotel.id}/rooms`, { roomNumber })));
      expect(codes(both)).toEqual([200, 409]);
    }));

    describe('contracted rooms', () => {
      let contracted: any;
      const contract = (totalRooms: number) =>
        ok(w.opA, 'post', `/hotels/${contracted.id}/allotments`, { checkIn: day(10), checkOut: day(20), totalRooms, contractPrice: 100 });
      const place = (allotment: any, booking: any) =>
        call(w.opA, 'post', `/hotels/${contracted.id}/assignments`, { allotmentId: allotment.id, bookingId: booking.id, checkIn: day(10), checkOut: day(12) });
      const booked = async (id: string) => (await ctx.prisma.allotment.findUniqueOrThrow({ where: { id } })).bookedRooms;

      beforeAll(async () => {
        contracted = await ok(w.opA, 'post', '/hotels', { name: `Contract hotel ${uniq()}`, city: 'MAKKAH' });
      });

      it('two people take the last two rooms, and only one takes the last', () => rounds(async () => {
        const b = await newBooking();
        const two = await contract(2);
        expect(codes(await Promise.all([place(two, b), place(two, b)]))).toEqual([200, 200]);
        const one = await contract(1);
        expect(codes(await Promise.all([place(one, b), place(one, b)]))).toEqual([200, 409]);
        expect([await booked(two.id), await booked(one.id)]).toEqual([2, 1]);
      }));

      it('a contract is not cut below its rooms in use while one is being given out', () => rounds(async () => {
        const b = await newBooking();
        const a = await contract(2);
        expect((await place(a, b)).status).toBeLessThan(300);
        const both = await Promise.all([place(a, b), call(w.opA, 'put', `/hotels/allotments/${a.id}`, { totalRooms: 1 })]);
        expect(codes(both)).toEqual([200, 409]);
      }));

      it('a cancelled booking gives its rooms back and takes no new one, whichever comes first', () => rounds(async () => {
        const b = await newBooking();
        const a = await contract(3);
        expect((await place(a, b)).status).toBeLessThan(300);
        const [cancelled] = await Promise.all([call(w.opA, 'post', `/bookings/${b.id}/cancel`, {}), place(a, b)]);
        expect(cancelled.status).toBeLessThan(300);
        expect(await ctx.prisma.roomAssignment.count({ where: { bookingId: b.id } })).toBe(0);
        expect(await booked(a.id)).toBe(0);
      }));
    });
  });

  describe('vehicles, drivers and routes', () => {
    const vehicle = (capacity = 10) =>
      ok(w.transportA, 'post', '/transport/vehicles', { type: 'BUS', plateNumber: `P${uniq()}`, capacity });
    const driver = (extra: Record<string, unknown> = {}) =>
      ok(w.transportA, 'post', '/transport/drivers', { firstName: 'Race', lastName: uniq(), phone: '+966500000000', ...extra });
    const route = (extra: Record<string, unknown> = {}) =>
      ok(w.transportA, 'post', '/transport/routes', { name: `Route ${uniq()}`, originCity: 'JEDDAH', destCity: 'MAKKAH', ...extra });
    const trip = (body: Record<string, unknown>) => call(w.transportA, 'post', '/transport/assignments', { scheduledAt: at(10, 9), ...body });
    const booked = async (id: string) => (await ctx.prisma.vehicle.findUniqueOrThrow({ where: { id } })).bookedSeats;

    it('gives one vehicle, and one driver, to one of two overlapping trips', () => rounds(async () => {
      const [v, v2, v3, d] = [await vehicle(), await vehicle(), await vehicle(), await driver()];
      const sameVehicle = await Promise.all([trip({ vehicleId: v.id }), trip({ vehicleId: v.id, scheduledAt: `${day(10)}T09:30:00.000Z` })]);
      expect(codes(sameVehicle)).toEqual([200, 409]);
      const sameDriver = await Promise.all([v2, v3].map((x) => trip({ vehicleId: x.id, driverId: d.id })));
      expect(codes(sameDriver)).toEqual([200, 409]);
    }));

    it('one driver cannot drive two vehicles of the same departure', async () => {
      const [v, v2, d, r] = [await vehicle(), await vehicle(), await driver(), await route()];
      expect((await trip({ vehicleId: v.id, driverId: d.id, routeId: r.id })).status).toBe(201);
      expect((await trip({ vehicleId: v.id, driverId: d.id, routeId: r.id })).status).toBe(201);
      await refused(w.transportA, 'post', '/transport/assignments',
        { vehicleId: v2.id, driverId: d.id, routeId: r.id, scheduledAt: at(10, 9) }, /driver already has a trip/);
    });

    it('sees a trip that lasts for days', async () => {
      const [v, long] = [await vehicle(), await route({ durationMins: 3 * 24 * 60 })];
      expect((await trip({ vehicleId: v.id, routeId: long.id })).status).toBe(201);
      await refused(w.transportA, 'post', '/transport/assignments', { vehicleId: v.id, scheduledAt: at(12, 9) }, /already has a trip/);
      expect((await trip({ vehicleId: v.id, scheduledAt: at(14, 9) })).status).toBe(201);
    });

    it('sells the last seat of a route once, and never cuts a route below the seats sold', () => rounds(async () => {
      const [v, v2, r] = [await vehicle(), await vehicle(), await route({ totalSeats: 2 })];
      expect((await trip({ vehicleId: v.id, routeId: r.id })).status).toBe(201);
      const last = await Promise.all([v, v2].map((x) => trip({ vehicleId: x.id, routeId: r.id })));
      expect(codes(last)).toEqual([200, 409]);

      const cut = await route({ totalSeats: 2 });
      expect((await trip({ vehicleId: v.id, routeId: cut.id, scheduledAt: at(11, 9) })).status).toBe(201);
      const both = await Promise.all([
        trip({ vehicleId: v2.id, routeId: cut.id, scheduledAt: at(11, 9) }),
        call(w.transportA, 'put', `/transport/routes/${cut.id}`, { totalSeats: 1 }),
      ]);
      expect(both.filter((x) => x.status < 300)).toHaveLength(1);
    }));

    it('keeps enough seats in a vehicle for everybody on one departure', async () => {
      const [v, r] = [await vehicle(10), await route()];
      for (const passengerCount of [4, 3]) expect((await trip({ vehicleId: v.id, routeId: r.id, passengerCount })).status).toBe(201);
      await refused(w.transportA, 'put', `/transport/vehicles/${v.id}`, { capacity: 6 }, /7 passengers/, 400);
      await ok(w.transportA, 'put', `/transport/vehicles/${v.id}`, { capacity: 7 });
    });

    it('never archives a vehicle, driver or route that is being booked', () => rounds(async () => {
      const [v, v2, d, r] = [await vehicle(), await vehicle(), await driver(), await route()];
      const cases: [Record<string, unknown>, string][] = [
        [{ vehicleId: v.id }, `/transport/vehicles/${v.id}`],
        [{ vehicleId: v2.id, driverId: d.id }, `/transport/drivers/${d.id}`],
        [{ vehicleId: v2.id, routeId: r.id, scheduledAt: at(12, 9) }, `/transport/routes/${r.id}`],
      ];
      for (const [body, path] of cases) {
        expect([path, codes(await Promise.all([trip(body), call(w.transportA, 'delete', path)]))]).toEqual([path, [200, 409]]);
      }
    }));

    it('swaps the vehicles of two trips at once, and the seat counts stay right', () => rounds(async () => {
      const [v, v2] = [await vehicle(), await vehicle()];
      const a = (await trip({ vehicleId: v.id, passengerCount: 2 })).body.data;
      const b = (await trip({ vehicleId: v2.id, passengerCount: 3, scheduledAt: at(10, 14) })).body.data;
      const both = await Promise.all([
        call(w.transportA, 'put', `/transport/assignments/${a.id}`, { vehicleId: v2.id }),
        call(w.transportA, 'put', `/transport/assignments/${b.id}`, { vehicleId: v.id }),
      ]);
      expect(codes(both)).toEqual([200, 200]);
      expect([await booked(v.id), await booked(v2.id)]).toEqual([3, 2]);

      const [cancelled, added] = await Promise.all([
        call(w.transportA, 'post', `/transport/assignments/${b.id}/cancel`, {}),
        trip({ vehicleId: v.id, passengerCount: 4, scheduledAt: at(10, 18) }),
      ]);
      expect([cancelled.status < 300, added.status]).toEqual([true, 201]);
      expect(await booked(v.id)).toBe(4);
    }));

    it('starts no trip while its vehicle or driver is still on another one', async () => {
      const [v, d] = [await vehicle(), await driver()];
      const first = (await trip({ vehicleId: v.id, driverId: d.id })).body.data;
      const next = (await trip({ vehicleId: v.id, driverId: d.id, scheduledAt: at(10, 14) })).body.data;
      await ok(w.transportA, 'put', `/transport/assignments/${first.id}`, { status: 'IN_PROGRESS' });
      await refused(w.transportA, 'put', `/transport/assignments/${next.id}`, { status: 'IN_PROGRESS' }, /still on another trip/);
      await ok(w.transportA, 'put', `/transport/assignments/${first.id}`, { status: 'COMPLETED' });
      await ok(w.transportA, 'put', `/transport/assignments/${next.id}`, { status: 'IN_PROGRESS' });
    });

    it('a driver may work on the last day of the licence, in Saudi time', async () => {
      const [v, d] = [await vehicle(), await driver({ licenseExpiry: day(10) })];
      expect((await trip({ vehicleId: v.id, driverId: d.id, scheduledAt: at(10, 9) })).status).toBe(201);
      // 22:00 UTC is 01:00 of the next day in Saudi Arabia.
      await refused(w.transportA, 'post', '/transport/assignments', { vehicleId: v.id, driverId: d.id, scheduledAt: at(10, 22) }, /licence expires/);
    });

    it('moving a trip to a later day looks at the licence again', async () => {
      const [v, d] = [await vehicle(), await driver({ licenseExpiry: day(20) })];
      const t = (await trip({ vehicleId: v.id, driverId: d.id })).body.data;
      await refused(w.transportA, 'put', `/transport/assignments/${t.id}`, { scheduledAt: at(30, 9) }, /licence expires/);
      await ok(w.transportA, 'put', `/transport/assignments/${t.id}`, { scheduledAt: at(19, 9) });
    });

    describe('honest changes that must stay possible', () => {
      const edit = (id: string, body: Record<string, unknown>) => call(w.transportA, 'put', `/transport/assignments/${id}`, body);
      const stored = (id: string) => ctx.prisma.transportAssignment.findUniqueOrThrow({ where: { id } });
      const departure = async (v: any, d: any, r: any, counts: number[]) => {
        const trips: any[] = [];
        for (const passengerCount of counts) trips.push((await trip({ vehicleId: v.id, driverId: d?.id, routeId: r.id, passengerCount })).body.data);
        return trips;
      };

      it('delays a shared departure for everybody on it, and says how when only one booking is moved', async () => {
        const [v, d, r] = [await vehicle(), await driver(), await route({ durationMins: 120 })];
        const trips = await departure(v, d, r, [4, 3, 2]);
        const later = `${day(10)}T09:30:00.000Z`;
        await refused(w.transportA, 'put', `/transport/assignments/${trips[0].id}`, { scheduledAt: later }, /change the whole departure/);
        expect((await edit(trips[0].id, { scheduledAt: later, wholeDeparture: true })).status).toBe(200);
        for (const t of trips) {
          const now = await stored(t.id);
          expect([now.scheduledAt.toISOString(), now.driverId, now.vehicleId]).toEqual([later, d.id, v.id]);
          expect(now.rowVersion).toBeGreaterThan(t.rowVersion);
        }
        // Somebody who had another booking of this departure open does not overwrite the move.
        await refused(w.transportA, 'put', `/transport/assignments/${trips[1].id}`, { notes: 'x', rowVersion: trips[1].rowVersion }, /CHANGED_MEANWHILE/);
      });

      it('moves a shared departure to another vehicle, but not to one that is too small or busy', async () => {
        const [v, small, busy, other, d, r] = [await vehicle(), await vehicle(8), await vehicle(), await vehicle(), await driver(), await route()];
        const trips = await departure(v, d, r, [4, 3, 2]);
        expect((await trip({ vehicleId: busy.id })).status).toBe(201);
        for (const x of [small, busy]) expect((await edit(trips[0].id, { vehicleId: x.id, wholeDeparture: true })).status).toBe(409);
        expect((await stored(trips[1].id)).vehicleId).toBe(v.id);
        expect((await edit(trips[0].id, { vehicleId: other.id, wholeDeparture: true })).status).toBe(200);
        expect([await booked(v.id), await booked(other.id)]).toEqual([0, 9]);
      });

      it('leaves a cancelled booking of the departure alone, and keeps each other driver', async () => {
        const [v, d, r] = [await vehicle(), await driver(), await route()];
        const [a, b, gone] = await departure(v, d, r, [1, 1, 1]);
        await ok(w.transportA, 'post', `/transport/assignments/${gone.id}/cancel`, {});
        await ok(w.transportA, 'put', `/transport/assignments/${b.id}`, { driverId: null });
        expect((await edit(a.id, { scheduledAt: at(10, 12), wholeDeparture: true })).status).toBe(200);
        expect((await stored(gone.id)).scheduledAt.toISOString()).toBe(at(10, 9));
        expect((await stored(b.id)).driverId).toBeNull();
        expect((await stored(b.id)).scheduledAt.toISOString()).toBe(at(10, 12));
      });

      it('sells all seats of a repeating route again on the next departure, and those of a single one once', async () => {
        const [v, daily, once] = [await vehicle(4), await route({ totalSeats: 4 }), await route({ totalSeats: 4, departureAt: at(12, 9) })];
        expect((await trip({ vehicleId: v.id, routeId: daily.id, passengerCount: 4 })).status).toBe(201);
        expect((await trip({ vehicleId: v.id, routeId: daily.id, passengerCount: 4, scheduledAt: at(11, 9) })).status).toBe(201);
        const v2 = await vehicle(4);
        await refused(w.transportA, 'post', '/transport/assignments',
          { vehicleId: v2.id, routeId: daily.id, scheduledAt: at(11, 9) }, /Only 0 seat\(s\) left on route .* at that time/);
        expect((await ctx.prisma.transportRoute.findUniqueOrThrow({ where: { id: daily.id } })).status).toBe('ACTIVE');
        await refused(w.transportA, 'put', `/transport/routes/${daily.id}`, { totalSeats: 3 }, /4 seats already sold/, 400);
        await refused(w.transportA, 'put', `/transport/routes/${daily.id}`, { departureAt: at(10, 9) }, /8 seats already sold/, 400);

        expect((await trip({ vehicleId: v.id, routeId: once.id, passengerCount: 4, scheduledAt: at(12, 9) })).status).toBe(201);
        expect((await trip({ vehicleId: v.id, routeId: once.id, scheduledAt: at(13, 9) })).status).toBe(409);
        expect((await ctx.prisma.transportRoute.findUniqueOrThrow({ where: { id: once.id } })).status).toBe('FULLY_BOOKED');
      });

      it('renames and closes a route whose vehicle was made smaller', async () => {
        const v = await vehicle(10);
        const r = await route({ vehicleId: v.id, totalSeats: 10 });
        await ok(w.transportA, 'put', `/transport/vehicles/${v.id}`, { capacity: 8 });
        await ok(w.transportA, 'put', `/transport/routes/${r.id}`, { name: 'New name', totalSeats: 10, vehicleId: v.id });
        await refused(w.transportA, 'put', `/transport/routes/${r.id}`, { totalSeats: 9 }, /./, 400);
        await ok(w.transportA, 'put', `/transport/routes/${r.id}`, { status: 'COMPLETED' });
      });
    });
  });

  describe('Saudi dates', () => {
    // What a date picker in Saudi Arabia sends for midnight of day(30).
    const saudiMidnight = (days: number) => `${day(days - 1)}T21:00:00.000Z`;

    it('stores the day that was picked, not the day before', async () => {
      const dates = { departureDate: saudiMidnight(30), returnDate: saudiMidnight(40) };
      for (const row of [
        await newBooking(dates),
        await newGroup(5, dates),
        await ok(w.opA, 'post', '/packages', { name: `Dated ${uniq()}`, type: 'UMRAH', priceAdult: 1, ...dates }),
      ]) {
        expect([row.departureDate, row.returnDate].map((d: string) => d.slice(0, 10))).toEqual([day(30), day(40)]);
      }
      const hotel = await ok(w.hotelA, 'post', '/hotels', { name: `Dates ${uniq()}`, city: 'MAKKAH' });
      const stay = { hotelId: hotel.id, guestName: 'Guest' };
      const b = await ok(w.hotelA, 'post', '/hotels/bookings', { ...stay, checkIn: saudiMidnight(30), checkOut: saudiMidnight(32) });
      expect([b.checkIn, b.checkOut].map((d: string) => d.slice(0, 10))).toEqual([day(30), day(32)]);
      await refused(w.hotelA, 'post', '/hotels/bookings', { ...stay, checkIn: at(30, 8), checkOut: at(30, 18) }, /checkOut must be after/, 400);
    });
  });

  describe('two people editing one record', () => {
    it('the second save is refused and the first one stays', async () => {
      const hotel = await ok(w.hotelA, 'post', '/hotels', { name: `Edit ${uniq()}`, city: 'MAKKAH' });
      const type = await ok(w.hotelA, 'post', `/hotels/${hotel.id}/room-types`, { name: 'Double', capacity: '2' });
      const room = await ok(w.hotelA, 'post', `/hotels/${hotel.id}/rooms`, { roomNumber: '1' });
      const stay = await ok(w.hotelA, 'post', '/hotels/bookings', { hotelId: hotel.id, guestName: 'Guest', checkIn: day(5), checkOut: day(6) });
      const allotment = await ok(w.hotelA, 'post', `/hotels/${hotel.id}/allotments`, { checkIn: day(5), checkOut: day(9), totalRooms: 2, contractPrice: 1 });
      const vehicle = await ok(w.transportA, 'post', '/transport/vehicles', { type: 'BUS', plateNumber: `E${uniq()}`, capacity: 10 });
      const driver = await ok(w.transportA, 'post', '/transport/drivers', { firstName: 'Edit', lastName: uniq(), phone: '+966500000000' });
      const route = await ok(w.transportA, 'post', '/transport/routes', { name: `Edit ${uniq()}`, originCity: 'JEDDAH', destCity: 'MAKKAH' });
      const trip = await ok(w.transportA, 'post', '/transport/assignments', { vehicleId: vehicle.id, scheduledAt: at(5, 9) });
      const visa = await ok(w.visaA, 'post', '/compliance/visas', { applicantName: 'Edit', visaType: 'UMRAH' });
      const invoice = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Edit', subtotal: 100 });
      const records: [Actor, string, any, string?][] = [
        [w.opA, '/bookings', await newBooking()],
        [w.opA, '/packages', await newPackage(5), 'description'],
        [w.opA, '/groups', await newGroup(5), 'description'],
        [w.opA, '/pilgrims', await newPilgrim()],
        [w.hotelA, '/hotels', hotel],
        [w.hotelA, '/hotels/room-types', type, 'description'],
        [w.hotelA, '/hotels/rooms', room],
        [w.hotelA, '/hotels/bookings', stay],
        [w.hotelA, '/hotels/allotments', allotment],
        [w.transportA, '/transport/vehicles', vehicle],
        [w.transportA, '/transport/drivers', driver],
        [w.transportA, '/transport/routes', route],
        [w.transportA, '/transport/assignments', trip],
        [w.visaA, '/compliance/visas', visa],
        [w.opA, '/finance/invoices', invoice],
      ];
      for (const [who, path, record, field = 'notes'] of records) {
        const url = `${path}/${record.id}`;
        const { rowVersion } = record;
        expect([path, rowVersion]).toEqual([path, expect.any(Number)]);
        const saves = await Promise.all(['one', 'two'].map((text) => call(who, 'put', url, { [field]: text, rowVersion })));
        expect([path, codes(saves)]).toEqual([path, [200, 409]]);
        const winner = saves.find((s) => s.status < 300)!.body.data;
        await refused(who, 'put', url, { [field]: 'late', rowVersion }, /Someone else changed/);
        // An app offers to load the newer record for this refusal only, so it carries its own code.
        expect((await call(who, 'put', url, { [field]: 'late', rowVersion })).body.error.code).toBe('CHANGED_MEANWHILE');
        // The reloaded record can be saved; so can a client that sends no version.
        const saved = await ok(who, 'put', url, { [field]: 'again', rowVersion: winner.rowVersion });
        expect([path, saved.rowVersion > winner.rowVersion]).toEqual([path, true]);
        await ok(who, 'put', url, { [field]: 'older client' });
      }
    });

    it('moving a booking to another group or package counts as a change to it', async () => {
      const b = await newBooking();
      const moved = await ok(w.opA, 'put', `/bookings/${b.id}/assign-group`, { groupId: (await newGroup(5)).id });
      const sold = await ok(w.opA, 'put', `/bookings/${b.id}/assign-package`, { packageId: (await newPackage(5)).id });
      expect([moved.rowVersion, sold.rowVersion]).toEqual([b.rowVersion + 1, b.rowVersion + 2]);
      await refused(w.opA, 'put', `/bookings/${b.id}`, { notes: 'late', rowVersion: b.rowVersion }, /Someone else changed/);
      await ok(w.opA, 'put', `/bookings/${b.id}`, { notes: 'after', rowVersion: sold.rowVersion });
    });

    it('an invoice form opened as a draft is refused once the invoice was issued or linked elsewhere', async () => {
      const inv = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Draft', subtotal: 100 });
      const url = `/finance/invoices/${inv.id}`;
      const b = await newBooking();
      const linked = await ok(w.opA, 'put', url, { bookingId: b.id, rowVersion: inv.rowVersion });
      await refused(w.opA, 'put', url, { bookingId: null, rowVersion: inv.rowVersion }, /Someone else changed/);
      await ok(w.opA, 'put', `${url}/issue`, {});
      const late = await call(w.opA, 'put', url, { subtotal: 5, rowVersion: linked.rowVersion });
      expect([late.status, late.body.error.code]).toEqual([409, 'CHANGED_MEANWHILE']);
    });

    it('a payment does not get in the way of an invoice’s editor', async () => {
      const inv = await ok(w.opA, 'post', '/finance/invoices', { issuedToName: 'Paid', subtotal: 100 });
      const issued = await ok(w.opA, 'put', `/finance/invoices/${inv.id}/issue`, {});
      await ok(w.opA, 'post', `/finance/invoices/${inv.id}/payments`, { amount: 10, method: 'cash' });
      await ok(w.opA, 'put', `/finance/invoices/${inv.id}`, { notes: 'Edited', rowVersion: issued.rowVersion });
    });

    it('a visa form opened before the decision cannot blank the visa number', async () => {
      const v = await ok(w.visaA, 'post', '/compliance/visas', { applicantName: 'Decision', visaType: 'UMRAH' });
      const url = `/compliance/visas/${v.id}`;
      const step = (status: string) => ok(w.visaA, 'put', url, { status });
      const started = await step('DOCUMENTS_COLLECTING');
      expect(started.rowVersion).toBe(v.rowVersion + 1);
      await refused(w.visaA, 'put', url, { status: 'UNDER_REVIEW', rowVersion: v.rowVersion }, /Someone else changed/);
      await ctx.prisma.visaApplication.update({ where: { id: v.id }, data: { status: 'UNDER_REVIEW' } });
      const approved = await ok(w.visaA, 'put', `${url}/approve`, { visaNumber: 'V-1' });
      await refused(w.visaA, 'put', url, { externalRef: '', notes: 'late', rowVersion: started.rowVersion }, /Someone else changed/);
      expect((await ok(w.visaA, 'put', url, { notes: 'after', rowVersion: approved.rowVersion })).externalRef).toBe('V-1');
      // Closed applications still take notes, and still from the version that was read.
      const closed = await ok(w.visaA, 'put', url, { status: 'EXPIRED' });
      await refused(w.visaA, 'put', url, { notes: 'late', rowVersion: approved.rowVersion }, /Someone else changed/);
      await ok(w.visaA, 'put', url, { notes: 'closed', rowVersion: closed.rowVersion });
    });

    it('people joining a group do not get in the way of its editor', async () => {
      const g = await newGroup(5, { visibility: 'PUBLIC' });
      await ok(w.travelerA, 'post', `/groups/${g.id}/join`, {});
      await ok(w.opA, 'put', `/groups/${g.id}`, { description: 'Edited', rowVersion: g.rowVersion });
    });
  });
});
