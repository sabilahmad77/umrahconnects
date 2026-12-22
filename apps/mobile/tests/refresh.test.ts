import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRefreshAnswer } from '../lib/pure/refresh.ts';

test('a refresh answer with both tokens is accepted', () => {
  assert.deepEqual(readRefreshAnswer({ data: { accessToken: 'a2', refreshToken: 'r2' } }), { ok: true, accessToken: 'a2', refreshToken: 'r2' });
});

test('an answer without a new refresh token is a rejection, never "keep the spent one"', () => {
  assert.deepEqual(readRefreshAnswer({ data: { accessToken: 'a2' } }), { ok: false, reason: 'no-refresh-token' });
  assert.deepEqual(readRefreshAnswer({ data: { accessToken: 'a2', refreshToken: '' } }), { ok: false, reason: 'no-refresh-token' });
  assert.deepEqual(readRefreshAnswer({ data: { accessToken: 'a2', refreshToken: null } }), { ok: false, reason: 'no-refresh-token' });
  assert.deepEqual(readRefreshAnswer({ data: { accessToken: 'a2', refreshToken: 42 } }), { ok: false, reason: 'no-refresh-token' });
});

test('an answer without an access token is a rejection', () => {
  assert.deepEqual(readRefreshAnswer({ data: { refreshToken: 'r2' } }), { ok: false, reason: 'no-access-token' });
  assert.deepEqual(readRefreshAnswer({ data: {} }), { ok: false, reason: 'no-access-token' });
  assert.deepEqual(readRefreshAnswer({}), { ok: false, reason: 'no-access-token' });
  assert.deepEqual(readRefreshAnswer(null), { ok: false, reason: 'no-access-token' });
  assert.deepEqual(readRefreshAnswer('<html>'), { ok: false, reason: 'no-access-token' });
});

test('the rejection reason never carries a token value', () => {
  const answer = readRefreshAnswer({ data: { accessToken: 'secret-access' } });
  assert.equal(JSON.stringify(answer).includes('secret-access'), false);
});
