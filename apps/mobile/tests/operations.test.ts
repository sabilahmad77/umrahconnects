import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applicantBody, applicantDraft,
  bookingEditBody, bookingMoves, centsField, centsOrZero, departureChanged, driverBody, hotelBody, hotelDraft, licenseWarning, scheduleBody, invoiceEditBody, invoiceMoves, newBookingBody,
  newBookingTotal, newTravelerBody, packageBody, packageDraft, paymentBody, roomBody, routeSeatsText, seatsLeft, stayBody, travelerBody, tripBody, vehicleBody, wholeNumber, groupPlacesLeft, groupTakesPeople, leftText, travelerNote, packageSeatsLeft, seatsTakenText, tripTimesOn,
} from '../lib/pure/operations.ts';

const body = (r: any) => { assert.ok('body' in r, r.problem); return r.body; };
const problem = (r: any) => { assert.ok('problem' in r, 'should have been refused'); return r.problem as string; };

test('amounts and whole numbers are never guessed', () => {
  assert.equal(centsOrZero(''), 0);
  assert.equal(centsOrZero('0.00'), 0);
  assert.equal(centsOrZero('12,50'), 1250);
  assert.equal(centsOrZero('abc'), null);
  assert.equal(centsField(1250), '12.50');
  assert.equal(centsField(null), '');
  assert.equal(wholeNumber('', 1, 5), undefined);
  assert.equal(wholeNumber('٣', 1, 5), 3);
  assert.equal(wholeNumber('1.5', 1, 5), null);
  assert.equal(wholeNumber('6', 1, 5), null);
});

test('a finished booking offers no moves', () => {
  for (const status of ['COMPLETED', 'CANCELLED', 'REFUNDED', undefined]) assert.deepEqual(bookingMoves(status), []);
  assert.deepEqual(bookingMoves('DRAFT'), ['CONFIRMED']);
});

test('editing only the notes of a booking sends no dates', () => {
  const current = { departureDate: '2027-01-10T00:00:00.000Z', returnDate: '2027-01-20T00:00:00.000Z' };
  const same = { departure: '2027-01-10', ret: '2027-01-20', notes: 'Window seats' };
  assert.deepEqual(JSON.parse(JSON.stringify(body(bookingEditBody(same, current)))), { notes: 'Window seats' });
  assert.equal(body(bookingEditBody({ ...same, ret: '2027-01-21' }, current)).returnDate, '2027-01-21');
  problem(bookingEditBody({ ...same, ret: '' }, current));
  problem(bookingEditBody({ ...same, ret: '2027-01-09' }, current));
});

const pkg = { id: 'p1', basePriceCents: 500000, currency: 'USD' };
const booking = { pkg, lead: { id: 't1' }, travelers: '3', total: '', deposit: '', departure: '', ret: '', status: 'DRAFT', notes: '' };

test('a new booking takes the package price and currency unless a total is typed', () => {
  assert.equal(newBookingTotal(booking), 1500000);
  const plain = body(newBookingBody(booking));
  assert.equal(plain.currency, 'USD');
  assert.ok(!('totalAmountCents' in plain));
  assert.equal(body(newBookingBody({ ...booking, total: '12000.50' })).totalAmountCents, 1200050);
  assert.equal(body(newBookingBody({ ...booking, deposit: '1000.50' })).depositAmount, 1000.5);
});

test('a new booking refuses a deposit above the total, a free trip and missing choices', () => {
  problem(newBookingBody({ ...booking, deposit: '15000.01' }));
  problem(newBookingBody({ ...booking, pkg: { ...pkg, basePriceCents: 0 } }));
  problem(newBookingBody({ ...booking, lead: null }));
  assert.match(problem(newBookingBody({ ...booking, travelers: '3', pkg: { ...pkg, maxCapacity: 40, bookedCount: 38 } })), /Only 2 seats left/);
  assert.match(problem(newBookingBody({ ...booking, pkg: { ...pkg, maxCapacity: 40, bookedCount: 41 } })), /is full/);
  problem(newBookingBody({ ...booking, travelers: '0' }));
  problem(newBookingBody({ ...booking, total: '1,000' }));
});

test('a package keeps its price through an edit', () => {
  const sent = body(packageBody(packageDraft({ name: 'Ramadan', tripType: 'UMRAH', basePriceCents: 1200050, durationDays: 14, maxCapacity: 40 })));
  assert.deepEqual(sent, { name: 'Ramadan', type: 'UMRAH', priceAdult: 12000.5, durationDays: 14, maxCapacity: 40 });
});

test('amounts go only with a draft invoice', () => {
  const d = { name: 'Customer', email: '', subtotal: '100', tax: '15', due: '', notes: '' };
  assert.equal(body(invoiceEditBody(d, true)).subtotalCents, 10000);
  assert.ok(!('subtotalCents' in body(invoiceEditBody(d, false))));
  assert.deepEqual(invoiceMoves('PAID'), []);
});

test('a new subtotal changes the invoice line with it', () => {
  const d = { name: 'Customer', email: '', subtotal: '300', tax: '', due: '', notes: '' };
  const line = { description: 'Service', quantity: 1, unitPriceCents: 25050 };
  assert.deepEqual(body(invoiceEditBody(d, true, { subtotalCents: '25050', lineItems: [line] })).lineItems, [{ ...line, unitPriceCents: 30000 }]);
  assert.equal(body(invoiceEditBody(d, true, { subtotalCents: 90000, lineItems: [{ ...line, quantity: 3 }] })).lineItems[0].unitPriceCents, 10000);
  problem(invoiceEditBody(d, true, { subtotalCents: 90000, lineItems: [{ ...line, quantity: 7 }] }));
  problem(invoiceEditBody(d, true, { subtotalCents: 50100, lineItems: [line, line] }));
  const same = body(invoiceEditBody(d, true, { subtotalCents: 30000, lineItems: [line, line] }));
  assert.ok(!('subtotalCents' in same) && !('lineItems' in same));
});

test('a recorded payment is never above the balance or in the future', () => {
  const d = { amount: '50', method: 'cash', reference: '', paidOn: '2026-12-20' };
  assert.equal(body(paymentBody(d, 5000, '2026-12-23')).amountCents, 5000);
  problem(paymentBody({ ...d, amount: '50.01' }, 5000, '2026-12-23'));
  problem(paymentBody({ ...d, paidOn: '2026-12-24' }, 5000, '2026-12-23'));
});

test('nothing is made up about a traveler', () => {
  const d = { firstName: 'Test', lastName: 'Traveler', passport: 'X123', birth: '', nationality: '', gender: '', phone: '', email: '' };
  const sent = JSON.parse(JSON.stringify(body(newTravelerBody(d))));
  assert.deepEqual(sent, { firstName: 'Test', lastName: 'Traveler', passportNumber: 'X123' });
  assert.equal(body(newTravelerBody({ ...d, nationality: 'pk' })).nationality, 'PK');
  problem(newTravelerBody({ ...d, birth: '31/12/1980' }));
  const edit = { ...d, firstNameAr: '', lastNameAr: '', passportExpiry: '', address: '', status: 'LEAD', notes: '' };
  assert.equal(body(travelerBody(edit)).dateOfBirth, null);
});

const trip = {
  vehicle: { id: 'v1', capacity: 10, plateNumber: 'ABC' }, driver: null, route: null, day: '2027-01-10', time: '14:30', passengers: '4',
  customerName: '', customerPhone: '', customerEmail: '', pickup: '', dropoff: '', price: '', status: 'SCHEDULED', notes: '',
};

test('a trip fits its vehicle and the seats left on its route', () => {
  assert.equal(body(tripBody(trip)).passengerCount, 4);
  problem(tripBody({ ...trip, passengers: '11' }));
  const route = { id: 'r1', totalSeats: 10, bookedSeats: 8, departureAt: '2027-01-10T11:30:00.000Z' };
  problem(tripBody({ ...trip, route }));
  // The trip being edited already holds three of the booked seats.
  body(tripBody({ ...trip, route }, { status: 'SCHEDULED', routeId: 'r1', passengerCount: 3 }));
  assert.ok(!('vehicleId' in body(tripBody(trip, { status: 'IN_PROGRESS' }))));
});

test('a route without a departure time has all its seats on every departure', () => {
  const route = { id: 'r1', totalSeats: 10, bookedSeats: 400, departureAt: null };
  assert.equal(seatsLeft(route), null);
  assert.equal(routeSeatsText(route), '10 seats each departure');
  assert.equal(body(tripBody({ ...trip, route, passengers: '10' })).passengerCount, 10);
  problem(tripBody({ ...trip, vehicle: { ...trip.vehicle, capacity: 50 }, route, passengers: '11' }));
  assert.equal(routeSeatsText({ ...route, departureAt: '2027-01-10T11:30:00.000Z', bookedSeats: 8 }), '2 seats left');
  assert.equal(routeSeatsText({ id: 'r2', totalSeats: null }), null);
});

test('the whole departure is changed only when asked and only when something shared changed', () => {
  const opened = { status: 'SCHEDULED', routeId: 'r1', vehicleId: 'v1', driverId: null, passengerCount: 4, scheduledAt: new Date(2027, 0, 10, 14, 30).toISOString() };
  const draft = { ...trip, route: { id: 'r1' } };
  assert.equal(departureChanged(draft, opened), false);
  assert.ok(!('wholeDeparture' in body(tripBody(draft, opened, true))));
  const later = { ...draft, time: '15:00' };
  assert.equal(departureChanged(later, opened), true);
  assert.equal(body(tripBody(later, opened, true)).wholeDeparture, true);
  assert.ok(!('wholeDeparture' in body(tripBody(later, opened))));
  assert.equal(departureChanged({ ...later, route: null }, opened), false);
  assert.equal(departureChanged(later, { ...opened, status: 'IN_PROGRESS' }), false);
});

test('a booking gives up a seat when somebody drops out, but never below the travelers listed', () => {
  const same = { departure: '', ret: '', notes: '' };
  const current = { travelerCount: 3, pilgrims: [{}, {}] };
  assert.ok(!('travelerCount' in body(bookingEditBody({ ...same, travelers: '3' }, current))));
  assert.equal(body(bookingEditBody({ ...same, travelers: '2' }, current)).travelerCount, 2);
  problem(bookingEditBody({ ...same, travelers: '1' }, current));
  problem(bookingEditBody({ ...same, travelers: '' }, current));
});

test('fleet status is sent only when someone changed it', () => {
  const v = { brand: '', model: '', year: '', plate: 'ABC', capacity: '10', type: 'VAN', status: 'BOOKED', notes: '' };
  assert.equal(body(vehicleBody(v, { status: 'BOOKED' })).status, undefined);
  assert.equal(body(vehicleBody({ ...v, status: 'AVAILABLE' }, { status: 'BOOKED' })).status, 'AVAILABLE');
  const driver = { firstName: 'A', lastName: 'B', phone: '1', email: '', license: '', expiry: '', status: '', notes: '' };
  assert.equal(body(driverBody(driver)).licenseExpiry, null);
});

test('hotel, room and stay rules match the server', () => {
  const h = { ...hotelDraft(), name: 'Hotel', distance: '300' };
  assert.equal(body(hotelBody(h)).distanceToHaram, 300);
  assert.ok(!('distanceToHaramMeters' in body(hotelBody(h))));
  problem(hotelBody({ ...h, checkIn: '25:00' }));
  const room = { number: '101', floor: '', capacity: '3', beds: '2', price: '', roomTypeId: '', status: '' };
  assert.equal(body(roomBody(room, { availableBeds: 3 })).availableBeds, 2);
  const stay = { hotel: { id: 'h1' }, guestName: 'Guest', guestEmail: '', guestPhone: '', guestNationality: '', checkIn: '2027-01-10', checkOut: '2027-01-12', guests: '2', room: null, amount: '', status: 'PENDING', notes: '' };
  assert.equal(body(stayBody(stay)).hotelId, 'h1');
  problem(stayBody({ ...stay, checkOut: '2027-01-10' }));
  problem(stayBody(stay, undefined, true));
});

test('a birth date in the future is refused', () => {
  const d = { firstName: 'A', lastName: 'B', passport: 'P1', birth: '2990-01-01', nationality: '', gender: '', phone: '', email: '' };
  assert.match(problem(newTravelerBody(d)), /future/);
  assert.equal(body(newTravelerBody({ ...d, birth: '1980-01-01' })).dateOfBirth, '1980-01-01');
});

test('scheduling an accepted transport offer needs a vehicle, a time and room', () => {
  const d = { vehicle: { id: 'v1', plateNumber: 'KSA 1', capacity: 30 }, route: null, day: '2027-01-15', time: '14:30', passengers: '12', notes: ' ' };
  assert.deepEqual(body(scheduleBody(d)), { vehicleId: 'v1', routeId: undefined, scheduledAt: new Date(2027, 0, 15, 14, 30).toISOString(), passengerCount: 12, notes: undefined });
  assert.match(problem(scheduleBody({ ...d, vehicle: null })), /vehicle/);
  assert.match(problem(scheduleBody({ ...d, time: '' })), /time/);
  assert.match(problem(scheduleBody({ ...d, passengers: '31' })), /seats 30/);
  assert.match(problem(scheduleBody({ ...d, route: { id: 'r1', totalSeats: 20, bookedSeats: 15, departureAt: '2027-01-01T08:00:00.000Z' } })), /5 seats/);
  // A route without a departure time repeats: its seats are free again on every departure.
  assert.ok('body' in scheduleBody({ ...d, route: { id: 'r1', totalSeats: 20, bookedSeats: 15 } }));
  assert.match(problem(scheduleBody({ ...d, route: { id: 'r1', totalSeats: 5, bookedSeats: 0 } })), /5 seats on each departure/);
});

test('a license is mentioned only when it has expired or soon will', () => {
  const now = Date.parse('2026-12-23T00:00:00Z');
  assert.match(licenseWarning('2026-01-01', now)!, /^License expired/);
  assert.match(licenseWarning('2027-01-10', now)!, /^License expires/);
  // Still valid on its last day.
  assert.match(licenseWarning('2026-12-20T00:00:00.000Z', Date.parse('2026-12-20T15:00:00Z'))!, /^License expires/);
  assert.match(licenseWarning('2026-12-20T00:00:00.000Z', Date.parse('2026-12-20T21:30:00Z'))!, /^License expired/);
  assert.equal(licenseWarning('2028-01-01', now), null);
  assert.equal(licenseWarning(null, now), null);
});

test('seats and places left are shown only when the server gave both numbers', () => {
  assert.equal(packageSeatsLeft({ maxCapacity: 40, bookedCount: 12 }), 28);
  assert.equal(packageSeatsLeft({ maxCapacity: 10, bookedCount: 12 }), 0);
  assert.equal(packageSeatsLeft({ maxCapacity: 40 }), null);
  assert.equal(seatsTakenText({ maxCapacity: 40, bookedCount: 12 }), '12 of 40 seats taken');
  assert.equal(seatsTakenText({ maxCapacity: 40 }), 'up to 40 travelers');
  assert.equal(seatsTakenText({}), null);
  assert.equal(groupPlacesLeft({ capacity: 5, enrolledCount: 4 }), 1);
  assert.equal(groupPlacesLeft({ capacity: 0, enrolledCount: 4 }), null);
  assert.deepEqual([leftText(null, 'seat'), leftText(0, 'seat'), leftText(1, 'place')], [null, 'Full', '1 place left']);
  assert.ok(groupTakesPeople({ status: 'PLANNING' }));
  assert.ok(!groupTakesPeople({ status: 'COMPLETED' }));
});

test('a package limit cannot go below the seats already taken', () => {
  const saved = { name: 'Ramadan', tripType: 'UMRAH', basePriceCents: 100, maxCapacity: 40, bookedCount: 12 };
  const draft = packageDraft(saved);
  assert.match(problem(packageBody({ ...draft, capacity: '11' }, saved)), /12 seats already taken/);
  assert.equal(body(packageBody({ ...draft, capacity: '12' }, saved)).maxCapacity, 12);
  // One that is already over its limit can still have its name or price edited.
  assert.equal(body(packageBody({ ...draft, capacity: '10' }, { ...saved, maxCapacity: 10 })).maxCapacity, 10);
});

test('a chosen vehicle or driver shows its open trips that day', () => {
  const at = (day: number, hour: number) => new Date(2027, 0, day, hour, 30).toISOString();
  const trips = [
    { id: 'a', status: 'SCHEDULED', scheduledAt: at(5, 14) }, { id: 'b', status: 'CONFIRMED', scheduledAt: at(5, 9) },
    { id: 'c', status: 'CANCELLED', scheduledAt: at(5, 10) }, { id: 'd', status: 'SCHEDULED', scheduledAt: at(6, 9) },
  ];
  assert.deepEqual(tripTimesOn(trips, '2027-01-05'), ['09:30', '14:30']);
  assert.deepEqual(tripTimesOn(trips, '2027-01-05', 'a'), ['09:30']);
});

test('editing a visa applicant sends only what changed', () => {
  const opened = applicantDraft({ applicantName: 'Traveler', applicantPassport: null, applicantNationality: null, visaType: 'UMRAH' });
  assert.deepEqual(applicantBody({ ...opened, passport: ' ab123 ', nationality: 'pk' }, opened), { body: { applicantPassport: 'AB123', applicantNationality: 'PK' } });
  assert.deepEqual(applicantBody(opened, opened), { body: {} });
  assert.ok('problem' in applicantBody({ ...opened, name: ' ' }, opened));
  assert.ok('problem' in applicantBody({ ...opened, nationality: 'Pakistan' }, opened));
});

test('staff read who sees an invoice', () => {
  const [a, b] = [{ id: 'a', name: 'Amina' }, { id: 'b', name: 'Bilal' }];
  const only = { traveler: a, linked: true, visible: true, choices: [a] };
  assert.equal(travelerNote(only, 'ISSUED'), 'Amina sees it in their own account.');
  assert.match(travelerNote({ ...only, visible: false }, 'DRAFT'), /once it is issued/);
  assert.match(travelerNote({ ...only, visible: false }, 'VOID'), /because it is void/);
  assert.match(travelerNote({ ...only, linked: false, visible: false }, 'ISSUED'), /has not linked an account/);
  const family = { traveler: null, linked: false, visible: false, choices: [a, b] };
  assert.match(travelerNote(family, 'ISSUED'), /Choose who it is for/);
  assert.match(travelerNote({ ...family, choices: [] }, 'ISSUED'), /no traveler is tied to it/);
});
