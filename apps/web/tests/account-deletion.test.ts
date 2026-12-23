import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C14 — self-service account deletion against the auth lane's contract:
 * DELETE /api/v1/auth/me { password } → 204, or 409 ORG_OWNER_MUST_TRANSFER.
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
    expect(api.delete).toHaveBeenCalledWith('/auth/me', { data: { password: 'Secret-Pass-1' } });
  });

  it('a refusal rejects, so the page never signs out on a failed deletion', async () => {
    api.delete.mockRejectedValue(refused(409, 'ORG_OWNER_MUST_TRANSFER'));
    await expect(deleteAccount('x')).rejects.toMatchObject({ response: { status: 409 } });
  });

  it('an organization owner is told to transfer ownership first', () => {
    const p = deletionProblem(refused(409, 'ORG_OWNER_MUST_TRANSFER', 'Transfer the organization first.'));
    expect(p.kind).toBe('transfer');
    expect(p.title).toBe('Transfer your organization first');
    expect(p.body).toMatch(/another member the owner/);
    expect(p.body).toMatch(/Nothing was deleted/);
  });

  it('a wrong password says so, whichever way the server refuses it', () => {
    for (const e of [refused(400, 'CURRENT_PASSWORD_INCORRECT'), refused(401), refused(403), refused(400, 'INVALID_CREDENTIALS')]) {
      expect(deletionProblem(e).kind).toBe('password');
    }
    expect(deletionProblem(refused(401)).body).toBe('That password is not correct. Nothing was deleted.');
  });

  it('a Google-only account is told to set a password first', () => {
    expect(deletionProblem(refused(400, 'PASSWORD_NOT_SET')).kind).toBe('no-password');
  });

  it('anything else shows the server message, or a plain fallback', () => {
    expect(deletionProblem(refused(500, undefined, 'Service unavailable.'))).toEqual({ kind: 'other', title: 'Account not deleted', body: 'Service unavailable.' });
    expect(deletionProblem(new Error('')).body).toBe('Your account could not be deleted. Try again.');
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
