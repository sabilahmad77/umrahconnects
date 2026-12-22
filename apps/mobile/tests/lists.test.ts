import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countLabel, feedTagParam, marketCategoryOf, marketFiltersLocally, marketListingParams, searchParam,
} from '../lib/pure/lists.ts';

test('a count of one takes the singular noun', () => {
  assert.equal(countLabel(1, 'record'), '1 record');
  assert.equal(countLabel(0, 'record'), '0 records');
  assert.equal(countLabel(2, 'booking'), '2 bookings');
  assert.equal(countLabel(1, 'person', 'people'), '1 person');
  assert.equal(countLabel(3, 'person', 'people'), '3 people');
});

test('an unknown count shows a dash, never "undefined"', () => {
  assert.equal(countLabel(undefined, 'invoice'), '— invoices');
  assert.equal(countLabel(null, 'invoice'), '— invoices');
  assert.equal(countLabel(Number.NaN, 'seat'), '— seats');
  assert.equal(countLabel('4', 'seat'), '— seats');
});

test('large counts are grouped like the rest of the app', () => {
  assert.equal(countLabel(1234, 'record'), `${(1234).toLocaleString()} records`);
});

test('a blank search box sends no search parameter', () => {
  assert.equal(searchParam(''), undefined);
  assert.equal(searchParam('   '), undefined);
  assert.equal(searchParam(undefined), undefined);
  assert.equal(searchParam(null), undefined);
  assert.equal(searchParam('  Hilton '), 'Hilton');
});

test('the feed tag drops the hash, spaces and case, within the API limit', () => {
  assert.equal(feedTagParam('#Umrah'), 'umrah');
  assert.equal(feedTagParam('##umrah 2026'), 'umrah2026');
  assert.equal(feedTagParam(' # '), undefined);
  assert.equal(feedTagParam(''), undefined);
  assert.equal(feedTagParam('x'.repeat(80))?.length, 50);
});

test('listing types map to the four tiles', () => {
  assert.equal(marketCategoryOf('hotel_room'), 'hotels');
  assert.equal(marketCategoryOf('HOTEL'), 'hotels');
  assert.equal(marketCategoryOf('transport_service'), 'transport');
  assert.equal(marketCategoryOf('visa_service'), 'visa');
  assert.equal(marketCategoryOf('catering'), 'packages');
  assert.equal(marketCategoryOf('guide_service'), 'packages');
  assert.equal(marketCategoryOf(undefined), 'packages');
});

test('marketplace search and the single-category tiles go to the server', () => {
  assert.deepEqual(marketListingParams('all', ''), {});
  assert.deepEqual(marketListingParams('all', ' bus '), { search: 'bus' });
  assert.deepEqual(marketListingParams('hotels', ''), { category: 'hotel_room' });
  assert.deepEqual(marketListingParams('transport', 'jeddah'), { search: 'jeddah', category: 'transport_service' });
  assert.deepEqual(marketListingParams('visa', ''), { category: 'visa_service' });
  // Packages spans several API categories: the server searches, the tile filters what loaded.
  assert.deepEqual(marketListingParams('packages', 'ziyarat'), { search: 'ziyarat' });
  assert.equal(marketFiltersLocally('packages'), true);
  assert.equal(marketFiltersLocally('hotels'), false);
  assert.equal(marketFiltersLocally('all'), false);
});
