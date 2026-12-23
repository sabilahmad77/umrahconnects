import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleAvailability, googleButtonDisabled, googleNeedsTerms, googleStartUrl, parseMobileCallback } from '../lib/pure/google-callback.ts';

test('Continue with Google needs the terms box ticked and the server offering Google', () => {
  const available = { kind: 'available', stub: false } as const;
  assert.equal(googleButtonDisabled(available, false), true);
  assert.equal(googleButtonDisabled(available, true), false);
  assert.equal(googleButtonDisabled({ kind: 'disabled' }, true), true);
  assert.equal(googleButtonDisabled({ kind: 'web-only' }, true), true);
  assert.equal(googleButtonDisabled({ kind: 'unknown' }, true), true);
  assert.equal(googleButtonDisabled(null, true), true);
});

const TICKET = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0uVw';

test('start URL asks the API to return to /auth/mobile (accepted by the API returnTo rule)', () => {
  const url = googleStartUrl('https://api.example.com/api/v1/');
  assert.equal(url, 'https://api.example.com/api/v1/auth/google/start?returnTo=%2Fauth%2Fmobile');
  assert.match('/auth/mobile', /^\/(?![/\\])[\w\-./?=&%#]*$/);
});

test('acceptTerms=true is added only when the terms box was ticked', () => {
  const plain = 'https://api.example.com/api/v1/auth/google/start?returnTo=%2Fauth%2Fmobile';
  assert.equal(googleStartUrl('https://api.example.com/api/v1'), plain);
  assert.equal(googleStartUrl('https://api.example.com/api/v1', { acceptTerms: false }), plain);
  assert.equal(googleStartUrl('https://api.example.com/api/v1', { acceptTerms: true }), `${plain}&acceptTerms=true`);
});

test('google_terms_required from the API asks for the terms box', () => {
  const { error } = parseMobileCallback('umrahconnect://auth/google#error=google_terms_required');
  assert.equal(error, 'google_terms_required');
  assert.equal(googleNeedsTerms(error), true);
  assert.equal(googleNeedsTerms(parseMobileCallback('umrahconnect://auth/google#error=google_cancelled').error), false);
  assert.equal(googleNeedsTerms(null), false);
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
