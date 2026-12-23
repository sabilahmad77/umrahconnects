import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORIES, passwordProblem } from '../lib/pure/preferences.ts';

test('the notification types are exactly the ones the server accepts', () => {
  assert.deepEqual(CATEGORIES.map((c) => c.key), ['community', 'connections', 'messages', 'groups', 'requests', 'bookings', 'visa']);
});

test('a password change is checked before it is sent', () => {
  assert.match(passwordProblem('', 'abcdefg1', 'abcdefg1') ?? '', /current/);
  assert.match(passwordProblem('old', 'abcdefgh', 'abcdefgh') ?? '', /letter and a number/);
  assert.match(passwordProblem('abcdefg1', 'abcdefg1', 'abcdefg1') ?? '', /different/);
  assert.match(passwordProblem('old', 'abcdefg1', 'abcdefg2') ?? '', /do not match/);
  assert.equal(passwordProblem('old', 'abcdefg1', 'abcdefg1'), null);
});
