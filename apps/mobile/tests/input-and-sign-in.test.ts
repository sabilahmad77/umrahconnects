import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainAmount, toWesternDigits } from '../lib/pure/numbers.ts';
import { toCents } from '../lib/pure/payments.ts';
import { signInErrorMessage } from '../lib/pure/sign-in.ts';
import { statusBarStyle } from '../lib/pure/status-bar.ts';

test('Arabic and Persian digits become 0-9 and other text is untouched', () => {
  assert.equal(toWesternDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  assert.equal(toWesternDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
  assert.equal(toWesternDigits('٢٠٢٧-٠١-١٥'), '2027-01-15');
  assert.equal(toWesternDigits('+966 5a'), '+966 5a');
});

test('a comma is a decimal mark only when one or two digits follow it', () => {
  assert.equal(plainAmount('12,5'), '12.5');
  assert.equal(plainAmount('12,50'), '12.50');
  assert.equal(plainAmount('١٢٫٥'), '12.5');
  assert.equal(plainAmount('1,500'), '1,500');
});

test('amounts in cents accept local number formats and still refuse nonsense', () => {
  assert.equal(toCents('١٥٠'), 15000);
  assert.equal(toCents('99,95'), 9995);
  for (const bad of ['', '0', '-5', '1.234', '1,500', '١٬٥٠٠', '12,34,56', 'abc', '1e3']) assert.equal(toCents(bad), null, bad);
});

test('a wrong email or password never says which one was wrong', () => {
  assert.equal(signInErrorMessage({ kind: 'unauthorized', message: 'Invalid credentials' }), 'Email or password is incorrect.');
  assert.equal(signInErrorMessage({ kind: 'unauthorized', message: 'Please sign in again.' }), 'Email or password is incorrect.');
});

test('the server\'s reason is shown when the account cannot be used', () => {
  for (const message of [
    'Account is locked. Contact your administrator.',
    'Your account has been suspended or deactivated. Contact your administrator.',
    'Your organization is not active. Contact support.',
    'Too many failed sign-in attempts. Try again later or reset your password.',
  ]) assert.equal(signInErrorMessage({ kind: 'unauthorized', message }), message);
  assert.equal(signInErrorMessage({ kind: 'network', message: 'No connection' }), 'No connection');
});

test('status bar icons are light on green headers and dark on light screens', () => {
  for (const path of ['/social', '/messages', '/market', '/more', '/hotels', '/booking/1']) assert.equal(statusBarStyle(path), 'light', path);
  for (const path of ['/', '/pilgrims', '/bookings', '/finance', '/login']) assert.equal(statusBarStyle(path), 'dark', path);
});
