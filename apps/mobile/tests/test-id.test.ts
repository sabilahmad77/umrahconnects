import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testId } from '../lib/pure/test-id.ts';

// The flows in e2e/ find elements by these ids.
test('ids come from the visible label', () => {
  assert.equal(testId('row', 'Packages'), 'row-packages');
  assert.equal(testId('field', 'Star rating'), 'field-star-rating');
  assert.equal(testId('option', 'Status', 'On hold'), 'option-status-on-hold');
});

test('hints in the label are left out, so rewording a hint does not change the id', () => {
  assert.equal(testId('field', 'Notes (optional)'), 'field-notes');
});
