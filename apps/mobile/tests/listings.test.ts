import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookingTotalCents, isBookable, listingBody, listingDraft, listingFacts, listingMoves, listingPrice, quoteActions } from '../lib/pure/listings.ts';

test('a price is shown in the listing currency', () => {
  assert.equal(listingPrice({ priceCents: 125050, currency: 'USD', pricingModel: 'PER_PERSON' }), 'USD 1,250.50 per person');
  assert.equal(listingPrice({ priceCents: 0, currency: 'USD', pricingModel: 'FLAT' }), 'Price on request');
});

test('only the two prices the server totals can be booked directly', () => {
  assert.equal(bookingTotalCents({ priceCents: 1000, pricingModel: 'PER_PERSON' }, 3), 3000);
  assert.equal(bookingTotalCents({ priceCents: 1000, pricingModel: 'PER_GROUP' }, 3), 1000);
  for (const pricingModel of ['FLAT', 'PER_TRIP', 'PER_NIGHT']) assert.equal(isBookable({ priceCents: 1000, pricingModel }), false);
  assert.equal(isBookable({ priceCents: 0, pricingModel: 'PER_PERSON' }), false);
});

test('a seller cannot restore a listing the platform took down', () => {
  assert.deepEqual(listingMoves({ status: 'PUBLISHED' }).map((m) => m.to), ['PAUSED', 'ARCHIVED']);
  assert.deepEqual(listingMoves({ status: 'PUBLISHED', moderationStatus: 'TAKEN_DOWN' }), []);
});

test('a listing survives editing unchanged, and only its category details are sent', () => {
  const listing = { name: 'Coach', type: 'transport_service', priceCents: 125050, currency: 'USD', pricingModel: 'PER_TRIP', city: 'Makkah', description: 'x', imageUrls: ['a'], attributes: { city: 'Makkah', maxCapacity: 45, seats: 45, vehicleType: 'coach', roomType: 'double' } };
  assert.deepEqual(listingBody(listingDraft(listing)), {
    body: { title: 'Coach', category: 'transport_service', priceCents: 125050, currency: 'USD', pricingModel: 'PER_TRIP', city: 'Makkah', maxCapacity: 45, description: 'x', attributes: { seats: 45, vehicleType: 'coach' }, imageUrls: ['a'] },
  });
});

test('a listing form says what to correct', () => {
  const draft = { ...listingDraft(null), title: 'Room' };
  assert.equal('body' in listingBody(draft), true);
  assert.match((listingBody({ ...draft, title: ' ' }) as { problem: string }).problem, /title/);
  assert.match((listingBody({ ...draft, price: '1,000' }) as { problem: string }).problem, /price/);
  assert.match((listingBody({ ...draft, capacity: '2.5' }) as { problem: string }).problem, /Capacity/);
  assert.match((listingBody({ ...draft, details: { starRating: 'five' } }) as { problem: string }).problem, /stars/);
});

test('facts leave out bookkeeping fields', () => {
  assert.deepEqual(listingFacts({ attributes: { city: 'M', requestId: 'r', maxCapacity: 4, languages: ['ar', 'en'], nested: { a: 1 } } }), [
    { label: 'Largest party', value: '4' }, { label: 'Languages', value: 'ar, en' },
  ]);
});

test('an expired quote cannot be accepted but can be declined or priced again', () => {
  const now = Date.parse('2027-01-02T00:00:00Z');
  assert.deepEqual(quoteActions({ status: 'OFFERED', validUntil: '2027-01-01T00:00:00Z' }, now), { accept: false, decline: 'Decline', price: true, expired: true });
  assert.equal(quoteActions({ status: 'OFFERED' }, now).accept, true);
  assert.equal(quoteActions({ status: 'PENDING' }, now).decline, 'Withdraw');
  assert.deepEqual(quoteActions({ status: 'ACCEPTED' }, now), { accept: false, decline: null, price: false, expired: false });
});

test('a typed price of zero is questioned, an empty one means on request', () => {
  const draft = { ...listingDraft(), title: 'Room' };
  assert.ok('problem' in listingBody({ ...draft, price: '0' }));
  const free = listingBody({ ...draft, price: '' });
  assert.equal('body' in free && free.body.priceCents, 0);
});
