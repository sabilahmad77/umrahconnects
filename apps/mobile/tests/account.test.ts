import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accountDeletionWebUrl, DELETION_NOT_ALLOWED_MESSAGE, DELETION_RATE_LIMITED_MESSAGE, deletionBody, deletionOutcome, legalPages,
  DELETION_UNCONFIRMED_MESSAGE, OWNER_MUST_TRANSFER_MESSAGE, PASSWORD_REQUIRED_MESSAGE, PUBLIC_ACCOUNT_DELETE_URL, REAUTH_REQUIRED_MESSAGE, signupBody, WRONG_PASSWORD_MESSAGE,
} from '../lib/pure/account.ts';

test('the final DELETE /auth/me error codes each get their own answer', () => {
  assert.deepEqual(deletionOutcome(400, 'PASSWORD_INCORRECT'), { kind: 'wrong-password', message: WRONG_PASSWORD_MESSAGE });
  assert.deepEqual(deletionOutcome(400, 'PASSWORD_REQUIRED'), { kind: 'password-required', message: PASSWORD_REQUIRED_MESSAGE });
  assert.deepEqual(deletionOutcome(403, 'REAUTH_REQUIRED'), { kind: 'reauth-required', message: REAUTH_REQUIRED_MESSAGE });
  assert.deepEqual(deletionOutcome(403, 'ACCOUNT_DELETION_NOT_ALLOWED'), { kind: 'not-allowed', message: DELETION_NOT_ALLOWED_MESSAGE });
  assert.deepEqual(deletionOutcome(429), { kind: 'rate-limited', message: DELETION_RATE_LIMITED_MESSAGE });
  // A code on the wrong status is not trusted.
  assert.deepEqual(deletionOutcome(401, 'PASSWORD_INCORRECT'), { kind: 'failed' });
  assert.deepEqual(deletionOutcome(403, 'PASSWORD_INCORRECT'), { kind: 'failed' });
  assert.deepEqual(deletionOutcome(403), { kind: 'failed' });
});

test('a Google-only account sends an explicit {} with no password', () => {
  assert.deepEqual(deletionBody('', false), {});
  assert.deepEqual(deletionBody('ignored', false), {});
  assert.equal(JSON.stringify(deletionBody('', false)), '{}');
  assert.deepEqual(deletionBody('pw', true), { password: 'pw' });
  assert.equal(deletionBody('', true), null);
});

test('only a successful answer deletes the account on this device', () => {
  assert.deepEqual(deletionOutcome(204), { kind: 'deleted' });
  assert.deepEqual(deletionOutcome(200), { kind: 'deleted' });
  assert.deepEqual(deletionOutcome(401), { kind: 'failed' });
  assert.deepEqual(deletionOutcome(400), { kind: 'failed' });
  assert.deepEqual(deletionOutcome(500), { kind: 'failed' });
  // No answer at all is not proof that nothing was deleted.
  assert.deepEqual(deletionOutcome(undefined), { kind: 'unconfirmed', message: DELETION_UNCONFIRMED_MESSAGE });
});

test('an organization owner is told to transfer ownership first', () => {
  assert.deepEqual(deletionOutcome(409, 'ORG_OWNER_MUST_TRANSFER'), { kind: 'transfer-ownership', message: OWNER_MUST_TRANSFER_MESSAGE });
  assert.deepEqual(deletionOutcome(409, 'SOMETHING_ELSE'), { kind: 'failed' });
});

test('the password is sent as typed, and an empty box sends nothing', () => {
  assert.deepEqual(deletionBody(' pass word '), { password: ' pass word ' });
  assert.equal(deletionBody(''), null);
});

test('the deletion web page follows the build web origin', () => {
  assert.equal(accountDeletionWebUrl('https://umrahconnect.io'), 'https://umrahconnect.io/account/delete');
  assert.equal(accountDeletionWebUrl('https://umrahconnect.io/'), 'https://umrahconnect.io/account/delete');
  assert.equal(accountDeletionWebUrl(null), PUBLIC_ACCOUNT_DELETE_URL);
  assert.equal(accountDeletionWebUrl(''), PUBLIC_ACCOUNT_DELETE_URL);
  assert.equal(PUBLIC_ACCOUNT_DELETE_URL, 'https://umrahconnect.io/account/delete');
});

test('sign-up sends acceptTerms only after the box is ticked', () => {
  const input = { email: ' a@b.co ', password: 'pw', firstName: 'Ahmad', lastName: 'Khan', phone: '+966 5-1', acceptedTerms: false };
  assert.equal(signupBody(input), null);
  assert.deepEqual(signupBody({ ...input, acceptedTerms: true }), {
    email: 'a@b.co', password: 'pw', firstName: 'Ahmad', lastName: 'Khan', phone: '+96651', acceptTerms: true,
  });
  assert.equal('phone' in (signupBody({ ...input, phone: ' ', acceptedTerms: true }) ?? {}), false);
});

test('terms and privacy open on the website', () => {
  assert.deepEqual(legalPages('https://umrahconnect.io'), { terms: 'https://umrahconnect.io/terms', privacy: 'https://umrahconnect.io/privacy' });
  assert.deepEqual(legalPages(null), { terms: 'https://umrahconnect.io/terms', privacy: 'https://umrahconnect.io/privacy' });
});
