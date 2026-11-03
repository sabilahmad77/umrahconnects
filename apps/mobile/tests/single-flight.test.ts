import { test } from 'node:test';
import assert from 'node:assert/strict';
import { singleFlight } from '../lib/pure/single-flight.ts';

test('concurrent callers share one refresh; a later call starts a new one', async () => {
  let calls = 0;
  const refresh = singleFlight(async () => { calls += 1; await new Promise((r) => setTimeout(r, 10)); return `token-${calls}`; });
  const results = await Promise.all([refresh(), refresh(), refresh()]);
  assert.deepEqual(results, ['token-1', 'token-1', 'token-1']);
  assert.equal(calls, 1);
  assert.equal(await refresh(), 'token-2');
});

test('a failure is shared and does not block the next attempt', async () => {
  let calls = 0;
  const refresh = singleFlight(async () => { calls += 1; if (calls === 1) throw new Error('rejected'); return 'ok'; });
  const settled = await Promise.allSettled([refresh(), refresh()]);
  assert.equal(settled.every((s) => s.status === 'rejected'), true);
  assert.equal(await refresh(), 'ok');
});
