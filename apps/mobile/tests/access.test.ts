import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOpen, dashboardFor, parseProfile, type Profile } from '../lib/pure/access.ts';

function profile(over: Partial<Profile>): Profile {
  return {
    id: 'u1', email: 'x@example.com', roles: [], permissions: [], tenantId: 't1', tenantType: 'MU_ASSASA', tenantStatus: 'ACTIVE',
    tenant: { id: 't1', name: 'Org', slug: 'org', type: 'MU_ASSASA', status: 'ACTIVE' }, ...over,
  };
}

test('fails closed without a profile or permission list', () => {
  assert.equal(dashboardFor(null), null);
  assert.equal(canOpen(null, 'bookings'), false);
  assert.equal(canOpen(profile({}), 'bookings'), false);
  assert.equal(canOpen(profile({}), 'settings'), true);
});

test('dashboard comes from the server roles only when the capability is held', () => {
  assert.equal(dashboardFor(profile({ roles: ['HOTEL_MANAGER'], permissions: ['hotel:allotment:read'] })), 'hotel');
  // A hotel role name without the hotel capability does not unlock the hotel dashboard.
  assert.equal(dashboardFor(profile({ roles: ['HOTEL_MANAGER'], permissions: ['finance:report:read'] })), 'finance');
  assert.equal(dashboardFor(profile({ roles: ['VISA_OFFICER'], permissions: ['crm:pilgrim:read', 'visa:application:read'] })), 'compliance');
  assert.equal(dashboardFor(profile({ roles: ['OPERATOR_ADMIN'], permissions: ['crm:pilgrim:read'] })), 'operator');
  assert.equal(dashboardFor(profile({ roles: ['FINANCE_MANAGER'], permissions: ['finance:report:read', 'booking:booking:read'] })), 'finance');
});

test('platform and traveler are decided by organization', () => {
  const platform = profile({ tenantType: 'PLATFORM', permissions: ['platform:tenant:read', 'crm:pilgrim:read'] });
  assert.equal(dashboardFor(platform), 'admin');
  assert.equal(canOpen(platform, 'pilgrims'), false);
  const traveler = profile({ tenant: { id: 't', name: 'T', slug: 'umrah-connect-travelers', type: 'OPERATOR', status: 'ACTIVE' }, permissions: ['marketplace:listing:read', 'social:post:read'] });
  assert.equal(dashboardFor(traveler), 'pilgrim');
  assert.equal(canOpen(traveler, 'myBookings'), true);
  // Organizations book listings too, and their notices open this screen.
  assert.equal(canOpen(profile({ permissions: ['marketplace:listing:read'] }), 'myBookings'), true);
});

test('pending organizations open only always-on modules', () => {
  const p = profile({ tenantStatus: 'PENDING_KYC', permissions: ['crm:pilgrim:read'] });
  assert.equal(canOpen(p, 'pilgrims'), false);
  assert.equal(canOpen(p, 'notifications'), false);
  assert.equal(canOpen(p, 'settings'), true);
});

test('payments need both invoice and payment read', () => {
  assert.equal(canOpen(profile({ permissions: ['finance:invoice:read'] }), 'payments'), false);
  assert.equal(canOpen(profile({ permissions: ['finance:invoice:read', 'finance:payment:read'] }), 'payments'), true);
});

test('parseProfile accepts /auth/me and rejects incomplete payloads', () => {
  const p = parseProfile({ sub: 'u', id: 'u', tenantId: 't', tenantType: 'X', tenantStatus: 'ACTIVE', roles: ['A', 1], permissions: ['a:b:c'], tenant: { id: 't', name: 'N', slug: 's', type: 'X', status: 'ACTIVE' } });
  assert.ok(p);
  assert.deepEqual(p!.roles, ['A']);
  assert.equal(parseProfile({ id: 'u', tenantId: 't' }), null);
  assert.equal(parseProfile(null), null);
});

test('the terms are asked only when the server says so', () => {
  const raw = { id: 'u', tenantId: 't', permissions: [] };
  assert.equal(parseProfile({ ...raw, termsRequired: true })!.termsRequired, true);
  for (const value of [false, undefined, 'true']) assert.equal(parseProfile({ ...raw, termsRequired: value })!.termsRequired, false);
});
