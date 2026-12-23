import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alreadySaved, changesBetween, describeValue, pickRecord, rebaseDraft, sameValue } from '../lib/pure/edits.ts';

const opened = { name: 'Ramadan', price: '100.00', notes: '', driver: { id: 'd1', firstName: 'Ali' } as any };

test('loading the newer record keeps what was typed and takes the rest', () => {
  const typed = { ...opened, notes: 'Call first', price: '120.00' };
  const latest = { ...opened, name: 'Ramadan 2027', price: '110.00', driver: { id: 'd2', firstName: 'Omar' } };
  const shown = rebaseDraft(opened, typed, latest);
  assert.deepEqual(shown, { name: 'Ramadan 2027', price: '120.00', notes: 'Call first', driver: latest.driver });
  assert.deepEqual(changesBetween(opened, latest, shown), { taken: ['name', 'driver'], kept: ['price'] });
});

test('a field the person emptied stays empty', () => {
  assert.equal(rebaseDraft(opened, { ...opened, driver: null }, { ...opened, name: 'New' }).driver, null);
  assert.equal(rebaseDraft(opened, { ...opened, name: '' }, { ...opened, name: 'New' }).name, '');
});

test('typing the same value as the other person is no clash', () => {
  const latest = { ...opened, name: 'Same' };
  assert.deepEqual(changesBetween(opened, latest, rebaseDraft(opened, { ...opened, name: 'Same' }, latest)), { taken: ['name'], kept: [] });
});

test('chosen records are compared by id, not by how much of them was loaded', () => {
  assert.ok(sameValue({ id: 'd1' }, { id: 'd1', firstName: 'Ali' }));
  assert.ok(sameValue(null, undefined));
  assert.ok(!sameValue(null, { id: 'd1' }));
  assert.ok(!sameValue('', null));
});

test('their value is short and readable in the notice', () => {
  assert.equal(describeValue(''), 'empty');
  assert.equal(describeValue(null), 'empty');
  assert.equal(describeValue({ id: 'd1', firstName: 'Ali', lastName: 'Hassan' }), 'Ali Hassan');
  assert.equal(describeValue({ id: 'v1', plateNumber: 'ABC 123' }), 'ABC 123');
  assert.equal(describeValue({ id: 'r1', roomNumber: '12' }), 'Room 12');
  assert.equal(describeValue({ id: 'x' }), 'another record');
  assert.equal(describeValue('a\n b'), 'a b');
  assert.equal(describeValue('x'.repeat(80)).length, 60);
});

test('the newer record is found in a single answer and in a list', () => {
  assert.deepEqual(pickRecord({ id: 'a' }, 'a'), { id: 'a' });
  assert.deepEqual(pickRecord([{ id: 'a' }, { id: 'b' }], 'b'), { id: 'b' });
  assert.deepEqual(pickRecord({ items: [{ id: 'b' }] }, 'b'), { id: 'b' });
  assert.equal(pickRecord([], 'a'), null);
  assert.equal(pickRecord(undefined, 'a'), null);
});

test('a save whose answer was lost is recognised as the person\'s own', () => {
  const typed = { ...opened, notes: 'Call first ', driver: { id: 'd2' } };
  assert.ok(alreadySaved(typed, { ...opened, notes: 'Call first', driver: { id: 'd2', firstName: 'Omar' } }));
  assert.ok(!alreadySaved(typed, { ...opened, notes: 'Other', driver: { id: 'd2' } }));
  assert.ok(!alreadySaved(typed, opened));
});
