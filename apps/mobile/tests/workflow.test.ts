import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptOfferSummary, appRouteForLink, conversionLink, nextPageOf, requestActions, ticketActions, visaDecisionWaiting, visaNextSteps } from '../lib/pure/workflow.ts';

const submit = { canSubmit: true, canManage: false };
const manage = { canSubmit: false, canManage: true };
const both = { canSubmit: true, canManage: true };
const none = { canSubmit: false, canManage: false };

test('only moves the server allowed are offered, and only to accounts that may make them', () => {
  const moves = ['DOCUMENTS_COLLECTING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'];
  assert.deepEqual(visaNextSteps(moves, none), []);
  assert.deepEqual(visaNextSteps(moves, manage), ['APPROVED', 'REJECTED']);
  assert.deepEqual(visaNextSteps(moves, submit), ['UNDER_REVIEW', 'DOCUMENTS_COLLECTING', 'CANCELLED']);
  assert.deepEqual(visaNextSteps([], both), []);
  assert.deepEqual(visaNextSteps(undefined, both), []);
  assert.deepEqual(visaNextSteps(['SOMETHING_NEW'], both), []);
});

test('a decision waiting on someone else is said out loud', () => {
  assert.equal(visaDecisionWaiting(['APPROVED'], submit), true);
  assert.equal(visaDecisionWaiting(['APPROVED'], manage), false);
  assert.equal(visaDecisionWaiting(['CANCELLED'], submit), false);
});

test('ticket workflow matches the routes capabilities', () => {
  const open = ticketActions('OPEN', submit);
  assert.deepEqual([...open.moves], ['IN_PROGRESS', 'WAITING_ON_CUSTOMER']);
  assert.equal(open.resolve, true);
  assert.equal(open.escalate, false);
  assert.equal(open.close, false);
  assert.equal(open.note, true);

  const escalated = ticketActions('ESCALATED', both);
  assert.equal(escalated.escalate, false);
  assert.equal(escalated.resolve, true);

  const resolved = ticketActions('RESOLVED', both);
  assert.deepEqual([...resolved.moves], []);
  assert.equal(resolved.resolve, false);
  assert.equal(resolved.close, true);
  assert.equal(resolved.reopen, true);
  assert.equal(resolved.note, true);

  const closed = ticketActions('CLOSED', both);
  assert.equal(closed.close, false);
  assert.equal(closed.note, false);
  assert.equal(closed.assign, false);
  assert.equal(closed.reopen, true);

  assert.equal(ticketActions('RESOLVED', submit).reopen, false);
  assert.deepEqual([...ticketActions('OPEN', none).moves], []);
});

test('marketplace requests: owners decide, other organizations offer', () => {
  const r = { status: 'OPEN', serviceType: 'HOTEL', travelerId: 'u1', tenantId: 't1' };
  const owner = requestActions(r, { id: 'u1', tenantId: 't1', canManageListings: false });
  assert.equal(owner.isOwner, true);
  assert.equal(owner.close, true);
  assert.equal(owner.makeOffer, false);
  assert.equal(owner.decideOffer({ status: 'PENDING' }), true);
  assert.equal(owner.decideOffer({ status: 'ACCEPTED' }), false);

  const provider = requestActions(r, { id: 'u2', tenantId: 't2', canManageListings: true });
  assert.equal(provider.isOwner, false);
  assert.equal(provider.makeOffer, true);
  assert.equal(provider.close, false);
  assert.equal(provider.decideOffer({ status: 'PENDING' }), false);

  assert.equal(requestActions(r, { id: 'u3', tenantId: 't1', canManageListings: true }).makeOffer, false, 'own organization');
  assert.equal(requestActions({ ...r, status: 'CLOSED' }, { id: 'u2', tenantId: 't2', canManageListings: true }).makeOffer, false);
});

test('converting an accepted offer: not for transport, not twice', () => {
  const viewer = { id: 'u1', tenantId: 't1', canManageListings: false };
  const accepted = { status: 'ACCEPTED' };
  const r = { status: 'FULFILLED', serviceType: 'HOTEL', travelerId: 'u1', tenantId: 't1' };
  assert.equal(requestActions(r, viewer).convertOffer(accepted), true);
  assert.equal(requestActions({ ...r, serviceType: 'TRANSPORT' }, viewer).convertOffer(accepted), false);
  assert.equal(requestActions({ ...r, requirements: { _conversion: { at: 'x' } } }, viewer).convertOffer(accepted), false);
  assert.equal(requestActions(r, viewer).convertOffer({ status: 'PENDING' }), false);
});

test('notification links map to the matching screen, or to nothing', () => {
  assert.equal(appRouteForLink('/compliance/abc-1'), '/visa/abc-1');
  assert.equal(appRouteForLink('/visa-requests/abc'), '/visa-request/abc');
  assert.equal(appRouteForLink('/bookings/abc'), '/booking/abc');
  assert.equal(appRouteForLink('/requests/abc'), '/request/abc');
  assert.equal(appRouteForLink('/marketplace/abc'), '/listing/abc');
  assert.equal(appRouteForLink('/finance/invoices/abc'), '/invoice/abc');
  assert.equal(appRouteForLink('/travel-plan/invoices/abc'), '/my-invoice/abc');
  assert.equal(appRouteForLink('/finance-payments'), '/(tabs)/finance');
  assert.equal(appRouteForLink('/messages?c=abc'), '/messages?c=abc');
  assert.equal(appRouteForLink('/messages'), '/messages');
  assert.equal(appRouteForLink('/messages?c=../x'), '/messages');
  assert.equal(appRouteForLink('/social?post=abc'), '/social?post=abc');
  assert.equal(appRouteForLink('/social/groups/abc'), '/group/abc');
  assert.equal(appRouteForLink('/groups/abc'), '/group/abc');
  assert.equal(appRouteForLink('/connections'), '/connections');
  assert.equal(appRouteForLink('/pilgrims/abc'), '/pilgrim/abc');
  assert.equal(appRouteForLink('/settings'), '/settings');
  assert.equal(appRouteForLink('/marketplace?tab=quotes'), '/my-listings?tab=received');
  assert.equal(appRouteForLink('/marketplace?tab=quotes&side=requested'), '/my-listings?tab=requested');
  assert.equal(appRouteForLink('/pilgrims?expiring=1'), '/(tabs)/pilgrims?expiring=1');
  assert.equal(appRouteForLink('/compliance?expiring=1'), '/compliance?expiring=1');
  assert.equal(appRouteForLink('/transport/drivers?expiring=1'), '/transport?tab=drivers&expiring=1');
  assert.equal(appRouteForLink('/transport/drivers/abc-1'), '/transport?tab=drivers&expiring=1');
  for (const none_ of ['/admin-kyc', '/pilgrims', '/pilgrims?expiring=10', '/transport/drivers/a/b', '/marketplace', '/groups/a/b', 'https://evil.example.com/compliance/abc', '//evil.example.com', '', null, undefined, 42]) {
    assert.equal(appRouteForLink(none_), null, String(none_));
  }
});

test('paging: another page only while the server has more', () => {
  assert.equal(nextPageOf([{ items: [1, 2], total: 5 }]), 2);
  assert.equal(nextPageOf([{ items: [1, 2], total: 5 }, { items: [3, 4], total: 5 }]), 3);
  assert.equal(nextPageOf([{ items: [1, 2], total: 2 }]), undefined);
  assert.equal(nextPageOf([{ items: [], total: 5 }]), undefined);
  assert.equal(nextPageOf([{ items: [1] }]), undefined);
  assert.equal(nextPageOf([]), undefined);
});

test('an expired offer can no longer be answered', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const can = requestActions({ status: 'OPEN', serviceType: 'HOTEL', travelerId: 'u1', tenantId: 't1' }, { id: 'u1', tenantId: 't1', canManageListings: false }, now);
  const past = { status: 'PENDING', validUntil: '2026-12-22T00:00:00Z' };
  assert.equal(can.offerExpired(past), true);
  assert.equal(can.decideOffer(past), false);
  assert.equal(can.decideOffer({ status: 'PENDING', validUntil: '2026-12-24T00:00:00Z' }), true);
  assert.equal(can.offerExpired({ ...past, status: 'ACCEPTED' }), false);
});

test('only the provider who won a transport request schedules it, once', () => {
  const r = { status: 'FULFILLED', serviceType: 'TRANSPORT', travelerId: 'u1', tenantId: 't1' };
  const won = { status: 'ACCEPTED', providerId: 'p1' };
  const viewer = { id: 'p1', tenantId: 't2', canManageListings: true, canScheduleTrips: true };
  assert.equal(requestActions(r, viewer).scheduleOffer(won), true);
  assert.equal(requestActions(r, { ...viewer, canScheduleTrips: false }).scheduleOffer(won), false);
  assert.equal(requestActions(r, { ...viewer, id: 'u1' }).scheduleOffer(won), false);
  assert.equal(requestActions({ ...r, serviceType: 'HOTEL' }, viewer).scheduleOffer(won), false);
  assert.equal(requestActions({ ...r, requirements: { _conversion: {} } }, viewer).scheduleOffer(won), false);
});

test('accepting an offer names the seller, the price and the dates first', () => {
  const offer = { title: 'Coach', priceCents: 150000, currency: 'SAR', seller: { name: 'Rahala Coaches' } };
  const request = { serviceType: 'TRANSPORT', dateFrom: '2027-03-01T00:00:00.000Z', dateTo: '2027-03-09T00:00:00.000Z' };
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { timeZone: 'UTC' });
  assert.deepEqual(acceptOfferSummary(offer, request).split('\n'), [
    'Coach', 'Seller: Rahala Coaches', 'Price: SAR 1,500', `Dates: ${day(request.dateFrom)} – ${day(request.dateTo)}`, '',
    'The other offers on this request are declined. The seller then schedules your trip.',
  ]);
});

test('what is missing from an offer is said, not left out', () => {
  const lines = acceptOfferSummary({ priceCents: 9900 }, { serviceType: 'HOTEL', currency: 'QAR' }).split('\n');
  assert.deepEqual(lines.slice(0, 3), ['Seller: not named', 'Price: QAR 99', 'Dates: not set']);
  assert.match(lines[4], /You can then create the booking here\.$/);
});

test('a visa still valid today is not offered as expired', () => {
  const caps = { canSubmit: true, canManage: false };
  const has = (until: string | null) => visaNextSteps(['EXPIRED', 'CANCELLED'], caps, until, '2026-12-23').includes('EXPIRED');
  assert.deepEqual([has('2026-12-24T00:00:00.000Z'), has('2026-12-23T00:00:00.000Z'), has('2026-12-22T00:00:00.000Z'), has(null)], [false, false, true, true]);
});

test('a converted offer leads each side to its own screen', () => {
  assert.equal(conversionLink({ kind: 'LISTING_BOOKING' }, true)?.route, '/my-bookings');
  assert.equal(conversionLink({ kind: 'LISTING_BOOKING' }, false)?.route, '/received-bookings');
  assert.equal(conversionLink({ kind: 'VISA_APPLICATION', resultId: 'v1' }, false)?.route, '/visa/v1');
  assert.equal(conversionLink({ kind: 'VISA_APPLICATION', resultId: 'v1' }, true), null);
  assert.equal(conversionLink(undefined, true), null);
});
