import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayField, dayRange, endOfDay, momentFields, showDay, showMoment, todayLocal, typedDay, typedMoment, withLocalTimes } from '../lib/pure/dates.ts';

test('a typed day is blank, real or refused', () => {
  assert.equal(typedDay('  '), undefined);
  assert.equal(typedDay(' 2027-02-28 '), '2027-02-28');
  assert.equal(typedDay('2027-02-30'), null);
  assert.equal(typedDay('28/02/2027'), null);
});

test('a calendar day never shifts with the time zone, and an unknown one shows nothing', () => {
  assert.equal(dayField('2027-03-01T00:00:00.000Z'), '2027-03-01');
  assert.equal(showDay('2027-03-01T00:00:00.000Z'), new Date('2027-03-01T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC' }));
  assert.equal(showDay(null), null);
  assert.equal(dayRange(null, null), '');
  assert.equal(dayRange('2027-03-01', null), showDay('2027-03-01'));
  assert.equal(showMoment('nonsense'), '—');
});

test('a typed moment needs both a day and a time, and survives the round trip', () => {
  assert.equal(typedMoment('', ' '), undefined);
  assert.equal(typedMoment('2027-03-01', ''), null);
  assert.equal(typedMoment('2027-03-01', '25:00'), null);
  assert.equal(typedMoment('2027-13-01', '10:00'), null);
  assert.deepEqual(momentFields(typedMoment('2027-03-01', '9:05')), { day: '2027-03-01', time: '09:05' });
  assert.deepEqual(momentFields(undefined), { day: '', time: '' });
});

test('valid until a day means all of that day on this phone', () => {
  const end = new Date(endOfDay('2027-03-01'));
  assert.deepEqual([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours(), end.getMinutes()], [2027, 2, 1, 23, 59]);
});

test('today and the UTC moments in server messages are shown in the phone\'s time', () => {
  assert.equal(todayLocal(new Date(2027, 0, 5, 0, 30)), '2027-01-05');
  assert.equal(withLocalTimes('Vehicle A already has a trip at 2026-12-24 14:30 UTC'), `Vehicle A already has a trip at ${showMoment('2026-12-24T14:30:00Z')}`);
  assert.equal(withLocalTimes('Offer has expired'), 'Offer has expired');
});
