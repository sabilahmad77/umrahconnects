/**
 * What an organization's staff type into bookings, trips, hotel stays, the fleet, packages and
 * invoices, checked and turned into the API's request bodies. The server re-checks everything;
 * these refusals only save a round trip.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
import { dayField, momentFields, showDay, todayLocal, typedDay, typedMoment } from './dates.ts';
import { countLabel } from './lists.ts';
import { plainAmount, toWesternDigits } from './numbers.ts';
import { toCents } from './payments.ts';

export type FormResult = { body: Record<string, unknown> } | { problem: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v: string) => v.trim();

/** An amount that may be nothing: blank and zero are 0, and null is not an amount. */
export function centsOrZero(input: string): number | null {
  const t = plainAmount(input);
  return t === '' || /^0+(\.0{1,2})?$/.test(t) ? 0 : toCents(t);
}

/** Minor units as text for a form field. */
export function centsField(cents: unknown): string {
  const n = Number(cents);
  return cents === null || cents === undefined || !Number.isFinite(n) ? '' : n % 100 === 0 ? String(n / 100) : (n / 100).toFixed(2);
}

/** A typed whole number: `undefined` when blank, `null` when it is not one in range. */
export function wholeNumber(input: string, min: number, max: number): number | undefined | null {
  const t = toWesternDigits(input).trim();
  if (!t) return undefined;
  const n = Number(t);
  return /^\d+$/.test(t) && n >= min && n <= max ? n : null;
}

// ── Bookings ─────────────────────────────────────────────────────────────

/** Mirrors BOOKING_STATUS_TRANSITIONS on the server; paid statuses follow payments and cancelling is its own action. */
const BOOKING_MOVES: Readonly<Record<string, readonly string[]>> = {
  DRAFT: ['CONFIRMED'],
  CONFIRMED: ['DRAFT', 'VISA_PROCESSING'],
  PARTIALLY_PAID: ['VISA_PROCESSING'],
  FULLY_PAID: ['VISA_PROCESSING', 'TRAVELING'],
  VISA_PROCESSING: ['TRAVELING'],
  TRAVELING: ['COMPLETED'],
};
export const bookingMoves = (status: unknown): readonly string[] => BOOKING_MOVES[String(status)] ?? [];
export const bookingCancellable = (status: unknown): boolean => !['CANCELLED', 'COMPLETED', 'REFUNDED'].includes(String(status));

/** `current` is the booking being edited. Dates go only when changed: a closed booking takes notes but no new dates. */
/** People the booking is for: it holds that many package seats, also for people who are not listed yet. */
export const bookingTravelers = (b: any): number => Math.max(b?.travelerCount ?? 1, b?.pilgrims?.length ?? 0);

export function bookingEditBody(d: { departure: string; ret: string; notes: string; travelers?: string }, current: any = {}): FormResult {
  const departureDate = typedDay(d.departure);
  const returnDate = typedDay(d.ret);
  if (departureDate === null || returnDate === null) return { problem: 'Enter dates as YYYY-MM-DD.' };
  if (departureDate && returnDate && returnDate < departureDate) return { problem: 'The return date cannot be before the departure date.' };
  const was = { departure: dayField(current?.departureDate), ret: dayField(current?.returnDate) };
  if ((was.departure && !departureDate) || (was.ret && !returnDate)) return { problem: 'A date can be changed but not removed.' };
  const travelers = d.travelers === undefined ? undefined : wholeNumber(d.travelers, 1, 1000);
  if (d.travelers !== undefined && !travelers) return { problem: 'Enter between 1 and 1000 travelers.' };
  const listed = current?.pilgrims?.length ?? 0;
  if (travelers && travelers < listed) return { problem: `${countLabel(listed, 'traveler')} are listed on this booking. Remove a traveler first.` };
  return {
    body: {
      ...(!travelers || travelers === bookingTravelers(current) ? {} : { travelerCount: travelers }),
      departureDate: departureDate === was.departure ? undefined : departureDate,
      returnDate: returnDate === was.ret ? undefined : returnDate, notes: d.notes,
    },
  };
}

// ── Packages ─────────────────────────────────────────────────────────────

export const PACKAGE_TYPES = ['UMRAH', 'HAJJ', 'ZIYARAH', 'CUSTOM'] as const;
export interface PackageDraft { name: string; type: string; price: string; days: string; capacity: string }

export function packageDraft(p?: any): PackageDraft {
  return {
    name: p?.name ?? '', type: p?.tripType ?? 'UMRAH', price: centsField(p?.basePriceCents),
    days: String(p?.durationDays ?? ''), capacity: String(p?.maxCapacity ?? ''),
  };
}

/** Seats still free in a package; null when the API did not say. Every booking that is not cancelled or refunded takes some, a draft too. */
export const packageSeatsLeft = (p: any): number | null =>
  (p?.maxCapacity == null || p.bookedCount == null ? null : Math.max(0, Number(p.maxCapacity) - Number(p.bookedCount)));
export const seatsTakenText = (p: any): string | null => {
  if (p?.maxCapacity == null) return null;
  return p.bookedCount == null ? `up to ${countLabel(p.maxCapacity, 'traveler')}` : `${p.bookedCount} of ${countLabel(p.maxCapacity, 'seat')} taken`;
};
/** Places still free in a trip group; null when it has no limit or the API did not say. */
export const groupPlacesLeft = (g: any): number | null =>
  (!(Number(g?.capacity) > 0) || g.enrolledCount == null ? null : Math.max(0, Number(g.capacity) - Number(g.enrolledCount)));
export const groupTakesPeople = (g: any): boolean => !['COMPLETED', 'CANCELLED'].includes(g?.status);
export const leftText = (left: number | null, noun: string): string | null => (left === null ? null : left === 0 ? 'Full' : `${countLabel(left, noun)} left`);

/** `item` is the package being edited. */
export function packageBody(d: PackageDraft, item?: any): FormResult {
  if (text(d.name).length < 2) return { problem: 'Enter a package name of at least 2 characters.' };
  const cents = toCents(d.price);
  if (cents === null || cents > 1_000_000_000) return { problem: 'Enter the adult price as an amount such as 12000 or 12000.50.' };
  const durationDays = wholeNumber(d.days, 1, 365);
  if (durationDays === null) return { problem: 'Enter the length as whole days, from 1 to 365.' };
  const maxCapacity = wholeNumber(d.capacity, 1, 100_000);
  if (maxCapacity === null) return { problem: 'Enter the largest number of travelers as a whole number.' };
  const taken = Number(item?.bookedCount) || 0;
  if (maxCapacity !== undefined && maxCapacity < taken && maxCapacity < Number(item.maxCapacity)) return { problem: `${countLabel(taken, 'seat')} already taken by bookings, so this package cannot take fewer than ${taken} travelers.` };
  return { body: { name: text(d.name), type: d.type, priceAdult: cents / 100, durationDays, maxCapacity } };
}

// ── Invoices ─────────────────────────────────────────────────────────────

export type InvoiceMove = 'ISSUED' | 'SENT' | 'OVERDUE' | 'VOID';
/** Mirrors INVOICE_TRANSITIONS on the server, limited to the moves staff make by hand. */
const INVOICE_MOVES: Readonly<Record<string, readonly InvoiceMove[]>> = {
  DRAFT: ['ISSUED', 'SENT', 'VOID'],
  ISSUED: ['SENT', 'OVERDUE', 'VOID'],
  SENT: ['ISSUED', 'OVERDUE', 'VOID'],
  OVERDUE: ['ISSUED', 'SENT', 'VOID'],
  PARTIALLY_PAID: ['OVERDUE', 'VOID'],
};
export const invoiceMoves = (status: unknown): readonly InvoiceMove[] => INVOICE_MOVES[String(status)] ?? [];
export const invoiceEditable = (status: unknown): boolean => !['PAID', 'VOID', 'CANCELLED'].includes(String(status));

export function invoiceMovePath(id: string, to: InvoiceMove): { path: string; body?: Record<string, unknown> } {
  if (to === 'ISSUED') return { path: `/finance/invoices/${id}/issue` };
  if (to === 'VOID') return { path: `/finance/invoices/${id}/void` };
  return { path: `/finance/invoices/${id}/status`, body: { status: to } };
}

export interface InvoiceDraft { name: string; email: string; subtotal: string; tax: string; due: string; notes: string }

/**
 * The lines to save with a new subtotal. The server does not compare the two, and an invoice whose line shows
 * another amount than its total must not reach a customer.
 */
function linesForSubtotal(lines: readonly any[], subtotalCents: number): { lineItems?: unknown[] } | { problem: string } {
  if (!lines.length) return {};
  if (lines.length > 1) return { problem: 'This invoice has several lines, so its subtotal cannot be changed here. Cancel this draft and create a new one.' };
  const quantity = Number(lines[0].quantity ?? lines[0].qty ?? 1);
  if (!(quantity > 0) || subtotalCents % quantity !== 0) return { problem: `The subtotal must divide evenly over the quantity on the invoice, ${quantity}.` };
  return { lineItems: [{ description: lines[0].description, quantity, unitPriceCents: subtotalCents / quantity }] };
}

/** Amounts are sent only for a draft: once issued they are fixed. */
export function invoiceEditBody(d: InvoiceDraft, isDraft: boolean, saved: { subtotalCents?: unknown; lineItems?: unknown } = {}): FormResult {
  if (!text(d.name)) return { problem: 'Enter the customer name.' };
  if (text(d.email) && !EMAIL.test(text(d.email))) return { problem: 'Enter a valid email address.' };
  const dueDate = typedDay(d.due);
  if (dueDate === null) return { problem: 'Enter the due date as YYYY-MM-DD.' };
  const body: Record<string, unknown> = { issuedToName: text(d.name), counterpartyEmail: text(d.email) || undefined, dueDate: dueDate ?? null, notes: d.notes };
  if (!isDraft) return { body };
  const subtotalCents = toCents(d.subtotal);
  if (subtotalCents === null) return { problem: 'Enter a subtotal greater than zero, such as 1200 or 1200.50.' };
  const taxCents = centsOrZero(d.tax);
  if (taxCents === null) return { problem: 'Enter the tax as an amount such as 15 or 15.50.' };
  if (saved.subtotalCents != null && Number(saved.subtotalCents) === subtotalCents) return { body: { ...body, taxCents } };
  const lines = linesForSubtotal(Array.isArray(saved.lineItems) ? saved.lineItems : [], subtotalCents);
  if ('problem' in lines) return lines;
  return { body: { ...body, subtotalCents, taxCents, ...lines } };
}

export const PAYMENT_METHODS: Readonly<Record<string, string>> = {
  bank_transfer: 'Bank transfer', cash: 'Cash', card_terminal: 'Card (terminal)', cheque: 'Cheque',
};

/** A payment received outside the system. `today` is the phone's own calendar day. */
export function paymentBody(d: { amount: string; method: string; reference: string; paidOn: string }, outstanding: number, today: string): FormResult {
  const amountCents = toCents(d.amount);
  if (amountCents === null) return { problem: 'Enter an amount such as 1200 or 1200.50.' };
  if (amountCents > outstanding) return { problem: 'That is more than the invoice still owes.' };
  const day = typedDay(d.paidOn);
  if (!day) return { problem: 'Enter the day it was received as YYYY-MM-DD.' };
  if (day > today) return { problem: 'The payment date cannot be in the future.' };
  // Noon keeps the calendar day in nearby time zones; today is recorded as now, never ahead of the clock.
  const noon = typedMoment(day, '12:00') as string;
  const now = new Date().toISOString();
  return { body: { amountCents, method: d.method, referenceNumber: text(d.reference) || undefined, paidAt: noon > now ? now : noon } };
}

// ── Transport trips ──────────────────────────────────────────────────────

export const TRIP_STATUSES = ['DRAFT', 'SCHEDULED', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export const TRIP_START_STATUSES = ['DRAFT', 'SCHEDULED', 'CONFIRMED'] as const;
export const TRIP_ACTION: Readonly<Record<string, string>> = {
  SCHEDULED: 'Schedule', CONFIRMED: 'Confirm', IN_PROGRESS: 'Start trip', COMPLETED: 'Complete trip', CANCELLED: 'Cancel trip',
};
export const tripOpen = (status: unknown): boolean => !['COMPLETED', 'CANCELLED'].includes(String(status));
export const vehicleUsable = (v: any): boolean => v?.isActive !== false && !['INACTIVE', 'UNDER_MAINTENANCE'].includes(v?.status);
export const driverUsable = (d: any): boolean => d?.isActive !== false && d?.status !== 'INACTIVE';
export const routeBookable = (r: any): boolean => ['ACTIVE', 'FULLY_BOOKED'].includes(r?.status);
/** Seats still free on a shared route. Null without a seat limit, and for a route without a departure time: that one runs again and again, with all its seats each time. */
export const seatsLeft = (r: any): number | null => (r?.totalSeats == null || !r.departureAt ? null : Math.max(0, r.totalSeats - (r.bookedSeats ?? 0)));

/** What to show about a route's seats; null when it does not count them. */
export const routeSeatsText = (r: any): string | null =>
  (r?.totalSeats != null && !r.departureAt ? `${countLabel(r.totalSeats, 'seat')} each departure` : leftText(seatsLeft(r), 'seat'));

/** Whether an edit changes what the booking shares with the others on its departure. That can be done for all of them together. */
export function departureChanged(d: TripDraft, trip?: any): boolean {
  if (!trip?.routeId || !d.route || trip.status === 'IN_PROGRESS') return false;
  const was = momentFields(trip.scheduledAt);
  return d.vehicle?.id !== trip.vehicleId || (d.driver?.id ?? null) !== (trip.driverId ?? null) || d.route.id !== trip.routeId
    || text(d.day) !== was.day || text(d.time) !== was.time;
}

export interface TripDraft {
  vehicle: any | null; driver: any | null; route: any | null; day: string; time: string; passengers: string;
  customerName: string; customerPhone: string; customerEmail: string; pickup: string; dropoff: string; price: string; status: string; notes: string;
}

/** `trip` is the trip being edited. One under way keeps its vehicle, driver, route, time and passengers. */
export function tripBody(d: TripDraft, trip?: any, wholeDeparture = false): FormResult {
  const underWay = trip?.status === 'IN_PROGRESS';
  if (text(d.customerEmail) && !EMAIL.test(text(d.customerEmail))) return { problem: 'Enter a valid email address.' };
  const priceCents = centsOrZero(d.price);
  if (priceCents === null) return { problem: 'Enter the price as an amount such as 150 or 150.50.' };
  const body: Record<string, unknown> = {
    customerName: text(d.customerName), customerPhone: text(d.customerPhone), customerEmail: text(d.customerEmail) || null,
    pickupLocation: text(d.pickup), dropoffLocation: text(d.dropoff), priceCents, notes: text(d.notes),
  };
  if (underWay) return { body };
  if (!d.vehicle) return { problem: 'Choose the vehicle.' };
  const scheduledAt = typedMoment(d.day, d.time);
  if (!scheduledAt) return { problem: 'Enter the pickup day as YYYY-MM-DD and the time as 14:30.' };
  const passengerCount = wholeNumber(d.passengers, 1, 500);
  if (!passengerCount) return { problem: 'Enter between 1 and 500 passengers.' };
  if (d.vehicle.capacity && passengerCount > d.vehicle.capacity) return { problem: `Vehicle ${d.vehicle.plateNumber} seats ${d.vehicle.capacity}.` };
  if (d.route?.totalSeats != null && !d.route.departureAt && passengerCount > d.route.totalSeats) return { problem: `This route has ${countLabel(d.route.totalSeats, 'seat')} on each departure.` };
  const left = d.route ? seatsLeft(d.route) : null;
  // A trip being edited already holds its own seats on its route.
  const room = left === null ? null : left + (trip && trip.routeId === d.route.id ? trip.passengerCount ?? 0 : 0);
  if (room !== null && passengerCount > room) return { problem: `Only ${room} seats are left on this route.` };
  return {
    body: {
      ...body, vehicleId: d.vehicle.id, driverId: d.driver?.id ?? null, routeId: d.route?.id ?? null, scheduledAt, passengerCount,
      ...(trip ? {} : { status: d.status }), ...(wholeDeparture && departureChanged(d, trip) ? { wholeDeparture: true } : {}),
    },
  };
}

/** The trip a provider plans for a transport offer that was accepted. */
export function scheduleBody(d: { vehicle: any | null; route: any | null; day: string; time: string; passengers: string; notes: string }): FormResult {
  if (!d.vehicle) return { problem: 'Choose the vehicle.' };
  const scheduledAt = typedMoment(d.day, d.time);
  if (!scheduledAt) return { problem: 'Enter the pickup day as YYYY-MM-DD and the time as 14:30.' };
  const passengerCount = wholeNumber(d.passengers, 1, 500);
  if (!passengerCount) return { problem: 'Enter between 1 and 500 passengers.' };
  if (d.vehicle.capacity && passengerCount > d.vehicle.capacity) return { problem: `Vehicle ${d.vehicle.plateNumber} seats ${d.vehicle.capacity}.` };
  if (d.route?.totalSeats != null && !d.route.departureAt && passengerCount > d.route.totalSeats) return { problem: `This route has ${countLabel(d.route.totalSeats, 'seat')} on each departure.` };
  const left = d.route ? seatsLeft(d.route) : null;
  if (left !== null && passengerCount > left) return { problem: `Only ${left} seats are left on this route.` };
  return { body: { vehicleId: d.vehicle.id, routeId: d.route?.id, scheduledAt, passengerCount, notes: text(d.notes) || undefined } };
}

/** What to say about a driver's license, or null when nothing is wrong. The server refuses a trip after it expires. */
export function licenseWarning(expiry?: string | null, now = Date.now()): string | null {
  const at = new Date(expiry ?? '').getTime();
  if (!expiry || Number.isNaN(at)) return null;
  if (at < now) return `License expired ${showDay(expiry)}`;
  return at - now <= 30 * 86_400_000 ? `License expires ${showDay(expiry)}` : null;
}

/** Local pickup times of the open trips in `trips` on one day, earliest first. */
export function tripTimesOn(trips: readonly any[], day: string, except?: string): string[] {
  return trips.filter((t) => t.id !== except && tripOpen(t.status)).map((t) => momentFields(t.scheduledAt)).filter((m) => m.day === day).map((m) => m.time).sort();
}

// ── Fleet ────────────────────────────────────────────────────────────────

export const VEHICLE_TYPES: Readonly<Record<string, string>> = {
  VAN: 'Van', PRIVATE_CAR: 'Car', BUS_SMALL: 'Small bus', BUS_MEDIUM: 'Medium bus', BUS_LARGE: 'Large bus',
};
/** Statuses a manager sets by hand; "in service", "on trip" and "fully booked" follow the trips. */
export const FLEET_STATUSES = {
  vehicles: ['AVAILABLE', 'BOOKED', 'UNDER_MAINTENANCE'],
  drivers: ['AVAILABLE', 'ASSIGNED', 'OFF_DUTY'],
  routes: ['DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED'],
} as const;

/** Sent only when it was changed, so a status that follows the trips is never sent back. */
const changedStatus = (chosen: string, item?: any) => (chosen && chosen !== item?.status ? chosen : undefined);

export interface VehicleDraft { brand: string; model: string; year: string; plate: string; capacity: string; type: string; status: string; notes: string }
export function vehicleBody(d: VehicleDraft, item?: any): FormResult {
  if (!text(d.plate)) return { problem: 'Enter the plate number.' };
  const capacity = wholeNumber(d.capacity, 1, 100);
  if (!capacity) return { problem: 'Enter the number of seats, from 1 to 100.' };
  const year = wholeNumber(d.year, 1950, 2100);
  if (year === null) return { problem: 'Enter the year as four digits, such as 2022.' };
  return { body: { plateNumber: text(d.plate), capacity, type: d.type, brand: text(d.brand), model: text(d.model), year: year ?? (item ? null : undefined), notes: text(d.notes), status: changedStatus(d.status, item) } };
}

export interface DriverDraft { firstName: string; lastName: string; phone: string; email: string; license: string; expiry: string; status: string; notes: string }
export function driverBody(d: DriverDraft, item?: any): FormResult {
  if (!text(d.firstName) || !text(d.lastName) || !text(d.phone)) return { problem: 'Enter the first name, last name and phone number.' };
  if (text(d.email) && !EMAIL.test(text(d.email))) return { problem: 'Enter a valid email address.' };
  const licenseExpiry = typedDay(d.expiry);
  if (licenseExpiry === null) return { problem: 'Enter the license expiry as YYYY-MM-DD.' };
  return {
    body: {
      firstName: text(d.firstName), lastName: text(d.lastName), phone: text(d.phone), email: text(d.email) || null,
      licenseNumber: text(d.license), licenseExpiry: licenseExpiry ?? null, notes: text(d.notes), status: changedStatus(d.status, item),
    },
  };
}

export interface RouteDraft { name: string; origin: string; dest: string; distance: string; minutes: string; seats: string; seatPrice: string; status: string; notes: string }
export function routeBody(d: RouteDraft, item?: any): FormResult {
  if (!text(d.name)) return { problem: 'Enter the route name.' };
  if (!text(d.origin) || !text(d.dest)) return { problem: 'Enter the city it leaves from and the city it goes to.' };
  const distanceKm = wholeNumber(d.distance, 0, 10_000);
  if (distanceKm === null) return { problem: 'Enter the distance in whole kilometers.' };
  const durationMins = wholeNumber(d.minutes, 0, 10_000);
  if (durationMins === null) return { problem: 'Enter the duration in whole minutes.' };
  const totalSeats = wholeNumber(d.seats, 0, 10_000);
  if (totalSeats === null) return { problem: 'Enter the seats as a whole number, or leave it empty.' };
  const price = centsOrZero(d.seatPrice);
  if (price === null) return { problem: 'Enter the seat price as an amount such as 150 or 150.50.' };
  const none = item ? null : undefined;
  return {
    body: {
      name: text(d.name), originCity: text(d.origin), destCity: text(d.dest), distanceKm: distanceKm ?? none, durationMins: durationMins ?? none,
      totalSeats: totalSeats ?? none, pricePerSeatCents: text(d.seatPrice) ? price : none, notes: text(d.notes), status: changedStatus(d.status, item),
    },
  };
}

// ── Hotels ───────────────────────────────────────────────────────────────

export interface HotelDraft {
  name: string; city: string; country: string; stars: string; area: string; address: string; distance: string;
  contact: string; phone: string; email: string; checkIn: string; checkOut: string; notes: string;
}
export function hotelDraft(h?: any): HotelDraft {
  return {
    name: h?.name ?? '', city: h?.city ?? 'Makkah', country: h?.country ?? 'SA', stars: String(h?.starRating || ''), area: h?.area ?? '', address: h?.address ?? '',
    distance: String(h?.distanceToHaram ?? ''), contact: h?.contactPerson ?? '', phone: h?.phone ?? '', email: h?.email ?? '',
    checkIn: h?.checkInTime ?? '', checkOut: h?.checkOutTime ?? '', notes: h?.notes ?? '',
  };
}
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export function hotelBody(d: HotelDraft, item?: any): FormResult {
  if (!text(d.name)) return { problem: 'Enter the hotel name.' };
  if (!text(d.city)) return { problem: 'Enter the city.' };
  if (!/^[A-Za-z]{2}$/.test(text(d.country))) return { problem: 'Use the 2-letter country code, such as SA.' };
  const starRating = wholeNumber(d.stars, 1, 5);
  if (starRating === null) return { problem: 'Enter a star rating from 1 to 5, or leave it empty.' };
  const distanceToHaram = wholeNumber(d.distance, 0, 1_000_000);
  if (distanceToHaram === null) return { problem: 'Enter the distance to the Haram in whole meters.' };
  if (text(d.email) && !EMAIL.test(text(d.email))) return { problem: 'Enter a valid email address.' };
  const checkInTime = toWesternDigits(d.checkIn).trim();
  const checkOutTime = toWesternDigits(d.checkOut).trim();
  if ((checkInTime && !CLOCK.test(checkInTime)) || (checkOutTime && !CLOCK.test(checkOutTime))) return { problem: 'Enter times on a 24-hour clock, such as 15:00.' };
  return {
    body: {
      name: text(d.name), city: text(d.city), country: text(d.country).toUpperCase(), starRating: starRating ?? (item ? null : undefined), area: text(d.area), address: text(d.address),
      distanceToHaram: distanceToHaram ?? null, contactPerson: text(d.contact), phone: text(d.phone), email: text(d.email) || null,
      checkInTime: checkInTime || null, checkOutTime: checkOutTime || null, notes: text(d.notes),
    },
  };
}

export const ROOM_SETTABLE_STATUSES = ['AVAILABLE', 'MAINTENANCE', 'INACTIVE'] as const;
export interface RoomDraft { number: string; floor: string; capacity: string; beds: string; price: string; roomTypeId: string; status: string }
export function roomBody(d: RoomDraft, item?: any): FormResult {
  if (!text(d.number)) return { problem: 'Enter the room number.' };
  const capacity = wholeNumber(d.capacity, 1, 50);
  if (!capacity) return { problem: 'Enter how many people the room sleeps, from 1 to 50.' };
  const bedCount = wholeNumber(d.beds, 0, 50);
  if (bedCount === null) return { problem: 'Enter the number of beds as a whole number.' };
  const pricePerNightCents = centsOrZero(d.price);
  if (pricePerNightCents === null) return { problem: 'Enter the price as an amount such as 450 or 450.50.' };
  // Free beds can never exceed the beds in the room, so they shrink with it.
  const availableBeds = item && bedCount !== undefined && Number(item.availableBeds) > bedCount ? bedCount : undefined;
  return { body: { roomNumber: text(d.number), floor: text(d.floor) || null, capacity, bedCount, availableBeds, pricePerNightCents, roomTypeId: d.roomTypeId || null, status: changedStatus(d.status, item) } };
}

export function roomTypeBody(d: { name: string; occupancy: string; price: string }): FormResult {
  if (!text(d.name)) return { problem: 'Enter a name, such as Double.' };
  const occupancy = wholeNumber(d.occupancy, 1, 20);
  if (!occupancy) return { problem: 'Enter how many people it sleeps, from 1 to 20.' };
  const basePriceCents = centsOrZero(d.price);
  if (basePriceCents === null) return { problem: 'Enter the price as an amount such as 450 or 450.50.' };
  return { body: { name: text(d.name), occupancy, basePriceCents } };
}

export const STAY_STATUSES = ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED', 'CANCELLED'] as const;
export const STAY_ACTION: Readonly<Record<string, string>> = {
  CONFIRMED: 'Confirm', CHECKED_IN: 'Check in', CHECKED_OUT: 'Check out', COMPLETED: 'Complete', CANCELLED: 'Cancel booking',
};

export interface StayDraft {
  hotel: any | null; guestName: string; guestEmail: string; guestPhone: string; guestNationality: string; checkIn: string; checkOut: string;
  guests: string; room: any | null; amount: string; status: string; notes: string;
}
export function stayBody(d: StayDraft, stay?: any, needsRoom = false): FormResult {
  if (!stay && !d.hotel) return { problem: 'Choose the hotel.' };
  if (!text(d.guestName)) return { problem: 'Enter the guest name.' };
  if (text(d.guestEmail) && !EMAIL.test(text(d.guestEmail))) return { problem: 'Enter a valid email address.' };
  if (text(d.guestNationality) && !/^[A-Za-z]{2}$/.test(text(d.guestNationality))) return { problem: 'Use the 2-letter country code for the nationality.' };
  const checkIn = typedDay(d.checkIn);
  const checkOut = typedDay(d.checkOut);
  if (!checkIn || !checkOut) return { problem: 'Enter the check-in and check-out days as YYYY-MM-DD.' };
  if (checkOut <= checkIn) return { problem: 'Check-out must be after check-in.' };
  const guests = wholeNumber(d.guests, 1, 500);
  if (!guests) return { problem: 'Enter between 1 and 500 guests.' };
  if (d.room?.capacity && guests > d.room.capacity) return { problem: `Room ${d.room.roomNumber} sleeps ${d.room.capacity}.` };
  if (needsRoom && !d.room) return { problem: 'Assign a room so the guest can check in.' };
  const totalAmountCents = centsOrZero(d.amount);
  if (totalAmountCents === null) return { problem: 'Enter the amount as 1200 or 1200.50.' };
  return {
    body: {
      guestName: text(d.guestName), guestEmail: text(d.guestEmail) || null, guestPhone: text(d.guestPhone), guestNationality: text(d.guestNationality).toUpperCase() || null,
      checkIn, checkOut, guests, roomId: d.room?.id ?? null, totalAmountCents, notes: text(d.notes),
      ...(stay ? {} : { hotelId: d.hotel.id, status: d.status, source: 'EXTERNAL' }),
    },
  };
}

// ── Travelers ────────────────────────────────────────────────────────────

export const TRAVELER_STATUSES = [
  'LEAD', 'PROSPECT', 'BOOKED', 'DOCUMENTS_PENDING', 'VISA_PENDING', 'VISA_APPROVED', 'VISA_REJECTED', 'TRAVELING', 'IN_KINGDOM', 'RETURNED', 'CANCELLED',
] as const;
export interface TravelerDraft {
  firstName: string; lastName: string; firstNameAr: string; lastNameAr: string; passport: string; passportExpiry: string; birth: string; nationality: string; gender: string; phone: string; email: string; address: string; status: string; notes: string;
}
const BORN_LATER = 'The date of birth cannot be in the future.';
export function travelerBody(d: TravelerDraft): FormResult {
  if (!text(d.firstName) || !text(d.lastName)) return { problem: 'Enter the first and last name.' };
  if (text(d.email) && !EMAIL.test(text(d.email))) return { problem: 'Enter a valid email address.' };
  const passportExpiry = typedDay(d.passportExpiry);
  const dateOfBirth = typedDay(d.birth);
  if (passportExpiry === null || dateOfBirth === null) return { problem: 'Enter dates as YYYY-MM-DD.' };
  if (dateOfBirth && dateOfBirth > todayLocal()) return { problem: BORN_LATER };
  if (text(d.nationality) && !/^[A-Za-z]{2}$/.test(text(d.nationality))) return { problem: 'Use the 2-letter country code for the nationality.' };
  return {
    body: {
      firstName: text(d.firstName), lastName: text(d.lastName), firstNameAr: text(d.firstNameAr), lastNameAr: text(d.lastNameAr),
      passportNumber: text(d.passport), passportExpiry: passportExpiry ?? null, dateOfBirth: dateOfBirth ?? null,
      nationality: text(d.nationality).toUpperCase() || null, gender: d.gender || undefined, address: text(d.address), phone: text(d.phone), email: text(d.email) || null, status: d.status, notes: text(d.notes),
    },
  };
}

/** Whatever is not known yet stays empty: these details go on visa applications, so none is made up. */
export function newTravelerBody(d: { firstName: string; lastName: string; passport: string; birth: string; nationality: string; gender: string; phone: string; email: string }): FormResult {
  if (!text(d.firstName) || !text(d.lastName) || !text(d.passport)) return { problem: 'Enter the first name, last name and passport number.' };
  const dateOfBirth = typedDay(d.birth);
  if (dateOfBirth === null) return { problem: 'Enter the date of birth as YYYY-MM-DD.' };
  if (dateOfBirth && dateOfBirth > todayLocal()) return { problem: BORN_LATER };
  if (text(d.nationality) && !/^[A-Za-z]{2}$/.test(text(d.nationality))) return { problem: 'Use the 2-letter country code for the nationality.' };
  if (text(d.email) && !EMAIL.test(text(d.email))) return { problem: 'Enter a valid email address.' };
  return {
    body: {
      firstName: text(d.firstName), lastName: text(d.lastName), passportNumber: text(d.passport), dateOfBirth,
      nationality: text(d.nationality).toUpperCase() || undefined, gender: d.gender || undefined, phone: text(d.phone) || undefined, email: text(d.email) || undefined,
    },
  };
}

export interface NewBookingDraft { pkg: any | null; lead: any | null; travelers: string; total: string; deposit: string; departure: string; ret: string; status: string; notes: string }

/** What the booking will cost: the typed total, or the package price for each traveler. Null when it is not an amount. */
export function newBookingTotal(d: Pick<NewBookingDraft, 'pkg' | 'travelers' | 'total'>): number | null {
  if (text(d.total)) return toCents(d.total);
  const count = wholeNumber(d.travelers, 1, 500);
  return d.pkg && count ? Number(d.pkg.basePriceCents ?? 0) * count : null;
}

export function newBookingBody(d: NewBookingDraft): FormResult {
  if (!d.pkg || !d.lead) return { problem: 'Choose a package and a lead traveler.' };
  const paxAdult = wholeNumber(d.travelers, 1, 500);
  if (!paxAdult) return { problem: 'Enter between 1 and 500 travelers.' };
  const left = packageSeatsLeft(d.pkg);
  if (left !== null && paxAdult > left) {
    return { problem: left ? `Only ${countLabel(left, 'seat')} left in ${d.pkg.name}, and ${paxAdult} are needed.` : `${d.pkg.name} is full. Choose another package or raise its number of travelers.` };
  }
  const total = newBookingTotal(d);
  if (!total) return { problem: 'Enter a total greater than zero, such as 25000 or 25000.50.' };
  const deposit = centsOrZero(d.deposit);
  if (deposit === null) return { problem: 'Enter the deposit as an amount such as 5000 or 5000.50.' };
  if (deposit > total) return { problem: 'The deposit cannot be more than the total.' };
  const dates = bookingEditBody({ departure: d.departure, ret: d.ret, notes: '' });
  if ('problem' in dates) return dates;
  return {
    body: {
      packageId: d.pkg.id, leadPilgrimId: d.lead.id, paxAdult, ...(text(d.total) ? { totalAmountCents: total } : {}), depositAmount: deposit ? deposit / 100 : undefined,
      currency: d.pkg.currency ?? 'SAR', departureDate: dates.body.departureDate, returnDate: dates.body.returnDate, status: d.status, notes: text(d.notes) || undefined,
    },
  };
}

// ── Visa applicant ───────────────────────────────────────────────────────

export const applicantDraft = (v: any) => ({
  name: v.applicantName ?? '', passport: v.applicantPassport ?? '', nationality: v.applicantNationality ?? '', visaType: v.visaType ?? '',
});

/** Only what was changed, so an older copy of the application on this phone does not undo a colleague's edit. */
export function applicantBody(d: ReturnType<typeof applicantDraft>, opened: ReturnType<typeof applicantDraft>): FormResult {
  if (!d.name.trim()) return { problem: 'Enter the name of the applicant.' };
  const nationality = d.nationality.trim().toUpperCase();
  if (nationality && !/^[A-Z]{2}$/.test(nationality)) return { problem: 'Enter the nationality as a 2-letter code, such as PK.' };
  const next = { name: d.name.trim(), passport: d.passport.trim().toUpperCase(), nationality, visaType: d.visaType.trim() };
  const names = { name: 'applicantName', passport: 'applicantPassport', nationality: 'applicantNationality', visaType: 'visaType' } as const;
  const body: Record<string, string> = {};
  for (const key of Object.keys(names) as (keyof typeof names)[]) if (next[key] !== opened[key]) body[names[key]] = next[key];
  return { body };
}

export interface InvoiceTravelerView {
  traveler: { id: string; name: string } | null;
  /** Chosen by the organization, or simply the booking's only traveler. */
  chosen: boolean;
  linked: boolean;
  visible: boolean;
  choices: { id: string; name: string }[];
}

/** With one traveler there is nothing to choose, unless the booking alone does not settle it. */
export const canChooseTraveler = (t: InvoiceTravelerView): boolean =>
  t.choices.length > 1 || (t.choices.length === 1 && (t.chosen || !t.traveler));

/** What staff read about who sees an invoice; the same words as on the website. */
export function travelerNote(t: InvoiceTravelerView, status: string): string {
  if (!t.traveler) {
    return t.choices.length
      ? 'No traveler sees it. The booking is for more than one person or was sold through a sub-agent, so choose who it is for.'
      : 'No traveler sees it, because no traveler is tied to it.';
  }
  if (!t.linked) return `It is for ${t.traveler.name}, who has not linked an account yet. Invite them from their traveler record.`;
  if (t.visible) return `${t.traveler.name} sees it in their own account.`;
  if (status === 'DRAFT') return `${t.traveler.name} will see it once it is issued.`;
  return `${t.traveler.name} does not see it, because it is ${status.toLowerCase()}.`;
}
