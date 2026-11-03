import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleAvailability, googleStartUrl, parseMobileCallback } from '../lib/pure/google-callback.ts';

const TICKET = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0uVw';

test('start URL asks the API to return to /auth/mobile (accepted by the API returnTo rule)', () => {
  const url = googleStartUrl('https://api.example.com/api/v1/');
  assert.equal(url, 'https://api.example.com/api/v1/auth/google/start?returnTo=%2Fauth%2Fmobile');
  assert.match('/auth/mobile', /^\/(?![/\\])[\w\-./?=&%#]*$/);
});

test('parses the ticket and outcome from the app redirect', () => {
  assert.deepEqual(parseMobileCallback(`umrahconnect://auth/google#ticket=${TICKET}&outcome=created`), { ticket: TICKET, outcome: 'created', error: null });
  assert.equal(parseMobileCallback(`umrahconnect://auth/google?ticket=${TICKET}`).ticket, TICKET);
});

test('rejects other schemes, malformed tickets and unknown outcomes', () => {
  assert.equal(parseMobileCallback(`https://evil.test/#ticket=${TICKET}`).ticket, null);
  assert.equal(parseMobileCallback('umrahconnect://auth/google#ticket=short').ticket, null);
  assert.equal(parseMobileCallback(`umrahconnect://auth/google#ticket=${TICKET}%3Cx%3E`).ticket, null);
  assert.equal(parseMobileCallback(`umrahconnect://auth/google#ticket=${TICKET}&outcome=admin`).outcome, null);
});

test('google status: disabled, stub and real', () => {
  assert.deepEqual(googleAvailability({ enabled: false, mode: 'google' }, true), { kind: 'disabled' });
  assert.deepEqual(googleAvailability({ enabled: true, mode: 'local-stub' }, true), { kind: 'available', stub: true });
  assert.deepEqual(googleAvailability({ enabled: true, mode: 'google' }, true), { kind: 'available', stub: false });
  assert.deepEqual(googleAvailability(undefined, true), { kind: 'unknown' });
});

test('google status: app sign-in stays off without the handoff opt-in', () => {
  assert.deepEqual(googleAvailability({ enabled: true, mode: 'google' }, false), { kind: 'web-only' });
  assert.deepEqual(googleAvailability({ enabled: true, mode: 'local-stub' }, false), { kind: 'web-only' });
  assert.deepEqual(googleAvailability({ enabled: false, mode: 'google' }, false), { kind: 'disabled' });
});
