import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C14 — self-service account deletion against the auth lane's contract:
 * DELETE /api/v1/auth/me { password? } → 204, or a refusal listed in lib/account-deletion.ts.
 * The API is mocked; the real route is exercised by the journeys once it lands.
 */
const api = vi.hoisted(() => ({ delete: vi.fn() }));
vi.mock('../lib/api', () => ({ apiClient: { delete: api.delete } }));

import { DELETE_ACCOUNT_PATH, apiErrorCode, deleteAccount, deletionProblem } from '../lib/account-deletion';
import { signInNotice } from '../lib/session';

const refused = (status: number, code?: string, message?: string) => ({ response: { status, data: { success: false, error: { ...(code ? { code } : {}), ...(message ? { message } : {}) } } } });

// A block body: a function returned from beforeEach would run as teardown.
beforeEach(() => {
  api.delete.mockReset();
});

describe('account deletion request (C14)', () => {
  it('sends the password in the body of DELETE /auth/me', async () => {
    api.delete.mockResolvedValue({ status: 204, data: '' });
    await deleteAccount('Secret-Pass-1');
    expect(DELETE_ACCOUNT_PATH).toBe('/auth/me');
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(api.delete).toHaveBeenCalledWith('/auth/me', { data: { password: 'Secret-Pass-1' }, headers: { 'Content-Type': 'application/json' } });
  });

  it('a Google-only account sends an empty JSON body, never an empty password', async () => {
    api.delete.mockResolvedValue({ status: 204, data: '' });
    await deleteAccount();
    await deleteAccount('');
    for (const [, config] of api.delete.mock.calls) expect(config.data).toEqual({});
  });

  it('a refusal rejects, so the page never signs out on a failed deletion', async () => {
    api.delete.mockRejectedValue(refused(409, 'ORG_OWNER_MUST_TRANSFER'));
    await expect(deleteAccount('x')).rejects.toMatchObject({ response: { status: 409 } });
  });

  it('the only administrator is told to add another one, or to contact support', () => {
    const p = deletionProblem(refused(409, 'ORG_OWNER_MUST_TRANSFER', 'Transfer the organization first.'));
    expect(p.kind).toBe('transfer');
    expect(p.title).toBe('Transfer your organization first');
    expect(p.body).toMatch(/another member an administrator/);
    expect(p.body).toMatch(/contact support/);
    expect(p.body).toMatch(/Nothing was deleted/);
  });

  it('the only member of an organization with open work is shown what the API says is open', () => {
    const message = 'You are the only member of your organization, and it still has open work: bookings (2). Nothing was deleted.';
    expect(deletionProblem(refused(409, 'ORG_HAS_OPEN_WORK', message))).toEqual({ kind: 'other', title: 'Account not deleted', body: message });
  });

  it('a missing or wrong password says so', () => {
    for (const code of ['PASSWORD_REQUIRED', 'PASSWORD_INCORRECT']) {
      expect(deletionProblem(refused(400, code))).toEqual({ kind: 'password', title: 'Incorrect password', body: 'That password is not correct. Nothing was deleted.' });
    }
  });

  it('an ended session or a guard refusal is not called a wrong password', () => {
    for (const e of [refused(401, 'UNAUTHORIZED', 'Sign in again.'), refused(403, 'FORBIDDEN', 'Not allowed.')]) {
      expect(deletionProblem(e).kind).toBe('other');
    }
  });

  it('a Google-only account with an old sign-in is asked to sign in with Google again', () => {
    const p = deletionProblem(refused(403, 'REAUTH_REQUIRED'));
    expect(p.kind).toBe('reauth');
    expect(p.body).toMatch(/Google again/);
  });

  it('a platform account cannot be deleted here', () => {
    expect(deletionProblem(refused(403, 'ACCOUNT_DELETION_NOT_ALLOWED')).kind).toBe('not-allowed');
  });

  it('too many attempts asks for a wait', () => {
    const p = deletionProblem(refused(429, 'TOO_MANY_REQUESTS'));
    expect(p.kind).toBe('rate-limited');
    expect(p.body).toMatch(/15 minutes/);
  });

  it('no answer or a server fault never claims the account still exists', () => {
    // The API closes the account before it removes files, so either can follow a real deletion.
    const unanswered = [new Error('Network Error'), { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }, refused(500, 'INTERNAL_ERROR', 'Internal server error'), refused(504)];
    for (const e of unanswered) {
      const p = deletionProblem(e);
      expect(p.kind).toBe('unknown');
      expect(p.title).toBe('We could not confirm the deletion');
      expect(p.body).toMatch(/may or may not have been deleted/);
      expect(p.body).not.toMatch(/Nothing was deleted/);
    }
  });

  it('any other refusal shows the server message, or a plain fallback', () => {
    expect(deletionProblem(refused(404, 'NOT_FOUND', 'Account not found'))).toEqual({ kind: 'other', title: 'Account not deleted', body: 'Account not found' });
    expect(deletionProblem(refused(400)).body).toBe('Your account could not be deleted. Try again.');
  });

  it('reads the error code only from the API envelope', () => {
    expect(apiErrorCode(refused(400, 'TERMS_REQUIRED'))).toBe('TERMS_REQUIRED');
    expect(apiErrorCode(refused(400))).toBeUndefined();
    expect(apiErrorCode(new Error('x'))).toBeUndefined();
  });

  it('after a deletion the sign-in page explains what happened', () => {
    expect(signInNotice('account-deleted')).toEqual({ tone: 'info', title: 'Your account was deleted', body: expect.stringMatching(/every device/) });
  });
});
