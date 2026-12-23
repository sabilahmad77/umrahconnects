import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addsRecord, atMost, createAttempts, fingerprint, keyGoesInBody, REMEMBER_MS, repeatNeedsNotice, type SavedAttempts, settles } from '../lib/pure/attempts.ts';

const setUp = () => {
  let time = 0;
  let n = 0;
  const attempts = createAttempts(() => time, () => `k${++n}`);
  attempts.belongTo('u1');
  return { attempts, wait: (ms: number) => { time += ms; } };
};
const invoice = { clientName: 'Al Noor', subtotalCents: 12000 };

test('a lost answer: the same record filled in again keeps the key', () => {
  const { attempts } = setUp();
  const first = attempts.start('/finance/invoices', invoice);
  attempts.answered(first, undefined);
  assert.equal(attempts.start('/finance/invoices', { ...invoice }).key, first.key);
});

test('a saved record: the same details afterwards are a new record', () => {
  const { attempts } = setUp();
  const first = attempts.start('/finance/invoices', invoice);
  attempts.answered(first, 201);
  assert.notEqual(attempts.start('/finance/invoices', invoice).key, first.key);
});

test('other details, or another path, get another key', () => {
  const { attempts } = setUp();
  const first = attempts.start('/finance/invoices', invoice);
  assert.notEqual(attempts.start('/finance/invoices', { ...invoice, subtotalCents: 1 }).key, first.key);
  assert.notEqual(attempts.start('/bookings', invoice).key, first.key);
});

test('a payment form keeps its own key, and a reopened one takes over the open one', () => {
  const { attempts } = setUp();
  const path = '/finance/invoices/i1/payments';
  const first = attempts.start(path, { amountCents: 100 }, 'form-1');
  assert.equal(first.key, 'form-1');
  attempts.answered(first, undefined);
  assert.equal(attempts.start(path, { amountCents: 100 }, 'form-2').key, 'form-1');
  const other = attempts.start(path, { amountCents: 200 }, 'form-1');
  assert.equal(other.key, 'form-1');
  attempts.answered(other, 201);
  assert.equal(attempts.start(path, { amountCents: 100 }, 'form-3').key, 'form-3', 'a spent key is never used for a later payment');
});

test('a payment received today is the same one a minute later, on any clock', () => {
  const { attempts } = setUp();
  const path = '/finance/invoices/i1/payments';
  const at = (day: number, hour: number, minute: number) => ({ amountCents: 100, paidAt: new Date(2026, 11, day, hour, minute).toISOString() });
  const first = attempts.start(path, at(23, 2, 59), 'form-1');
  attempts.answered(first, undefined);
  assert.equal(attempts.start(path, at(23, 3, 1), 'form-2').key, 'form-1');
  assert.equal(attempts.start(path, at(23, 9, 30), 'form-3').key, 'form-1');
  assert.equal(attempts.start(path, at(22, 12, 0), 'form-4').key, 'form-4', 'another day is another payment');
});

test('only an answer about the record itself closes an attempt', () => {
  for (const status of [undefined, 500, 502, 503, 504, 401, 403, 408, 429]) assert.equal(settles(status), false, String(status));
  for (const status of [200, 201, 400, 404, 409, 422]) assert.equal(settles(status), true, String(status));
  assert.equal(settles(409, 'IDEMPOTENT_REQUEST_IN_PROGRESS'), false);
});

test('an ended session does not forget the attempt; another account does', () => {
  const { attempts } = setUp();
  const first = attempts.start('/bookings', { a: 1 });
  attempts.answered(first, 401);
  attempts.belongTo('u1');
  assert.equal(attempts.start('/bookings', { a: 1 }).key, first.key);
  attempts.belongTo('u2');
  assert.notEqual(attempts.start('/bookings', { a: 1 }).key, first.key);
});

test('an old attempt is forgotten', () => {
  const { attempts, wait } = setUp();
  const first = attempts.start('/bookings', { a: 1 });
  wait(REMEMBER_MS + 1);
  assert.notEqual(attempts.start('/bookings', { a: 1 }).key, first.key);
});

test('new records are remembered; things done and undone are not', () => {
  for (const path of ['/bookings', '/hotels/bookings', '/transport/assignments', '/compliance/visas', '/finance/invoices', '/finance/invoices/x/payments',
    '/marketplace/requests', '/marketplace/requests/x/offers', '/marketplace/quotes', '/marketplace/listings/x/bookings', '/pilgrims', '/social/conversations/x/messages']) assert.ok(addsRecord(path), path);
  for (const path of ['/auth/login', '/groups/x/join', '/groups/x/leave', '/social/posts/x/react', '/social/posts/x/save', '/social/accounts/x/follow', '/bookings/x/cancel',
    '/bookings/x/pilgrims', '/connections/request', '/notifications/read-all', '/uploads']) assert.ok(!addsRecord(path), path);
});

test('payments carry the key in the body and have their own message', () => {
  assert.ok(keyGoesInBody('/finance/invoices/x/payments'));
  assert.ok(!keyGoesInBody('/finance/invoices'));
  assert.ok(repeatNeedsNotice('/finance/invoices'));
  assert.ok(repeatNeedsNotice('/groups'));
  for (const path of ['/finance/invoices/x/payments', '/social/posts', '/groups/x/posts']) assert.ok(!repeatNeedsNotice(path), path);
});

test('waiting for a refresh has an end, and a failed refresh is no error', async () => {
  const started = Date.now();
  await atMost(new Promise(() => undefined), 20);
  assert.ok(Date.now() - started < 1000);
  await atMost(Promise.reject(new Error('offline')), 10_000);
  assert.ok(Date.now() - started < 1000);
});

test('closing the app keeps an open attempt, without its details', () => {
  let stored = '';
  const store = (state: SavedAttempts) => { stored = JSON.stringify(state); };
  const before = createAttempts(() => 0, () => 'k1', store);
  before.belongTo('u1');
  before.start('/bookings', { notes: 'Fatima Noor' });
  assert.ok(!stored.includes('Fatima'));
  const restart = () => { const after = createAttempts(() => 1, () => 'k2', store); after.restore(JSON.parse(stored)); return after; };
  const same = restart();
  same.belongTo('u1');
  const again = same.start('/bookings', { notes: 'Fatima Noor' });
  assert.equal(again.key, 'k1');
  same.answered(again, 201);
  assert.deepEqual(JSON.parse(stored).open, []);
  before.start('/bookings', { notes: 'Fatima Noor' });
  const other = restart();
  other.belongTo('u2');
  assert.equal(other.start('/bookings', { notes: 'Fatima Noor' }).key, 'k2');
});

test('nothing stored, or something unreadable, is no problem', () => {
  const attempts = createAttempts(() => 0, () => 'k1');
  attempts.restore(null);
  attempts.restore({} as SavedAttempts);
  assert.equal(attempts.start('/bookings', {}).key, 'k1');
});

test('fingerprints differ for details that differ a little', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 20_000; i += 1) seen.add(fingerprint(`/finance/invoices/x/payments {"amountCents":${i}}`));
  assert.equal(seen.size, 20_000);
});
