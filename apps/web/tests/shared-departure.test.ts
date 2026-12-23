import { describe, expect, it } from 'vitest';
import { departureChanged, seatsLeft, seatsText } from '../components/transport/trip-shared';
import { toLocalInput } from '../hooks/use-transport';

describe('seats of a route', () => {
  it('counts what is left only for a route that runs once', () => {
    const once = { totalSeats: 10, bookedSeats: 8, departureAt: '2027-01-10T09:00:00.000Z' };
    expect([seatsLeft(once), seatsText(once)]).toEqual([2, '2 left']);
    const daily = { ...once, bookedSeats: 400, departureAt: null };
    expect([seatsLeft(daily), seatsText(daily)]).toEqual([null, '10 on each departure']);
    expect(seatsText({ totalSeats: null })).toBe('no seat limit');
  });
});

describe('changing a whole departure', () => {
  const trip = { routeId: 'r', vehicleId: 'v', driverId: null, scheduledAt: '2027-01-10T09:00:00.000Z' };
  const form = { routeId: 'r', vehicleId: 'v', driverId: '', scheduledAt: toLocalInput(trip.scheduledAt) };

  it('is offered when something the bookings share changes', () => {
    expect(departureChanged(trip, form)).toBe(false);
    expect(departureChanged(trip, { ...form, vehicleId: 'other' })).toBe(true);
    expect(departureChanged(trip, { ...form, driverId: 'd' })).toBe(true);
    expect(departureChanged(trip, { ...form, scheduledAt: toLocalInput('2027-01-10T09:30:00.000Z') })).toBe(true);
  });

  it('is not offered for a new trip or a private transfer', () => {
    expect(departureChanged(undefined, form)).toBe(false);
    expect(departureChanged({ ...trip, routeId: null }, { ...form, vehicleId: 'other' })).toBe(false);
    expect(departureChanged(trip, { ...form, routeId: '' })).toBe(false);
  });
});
