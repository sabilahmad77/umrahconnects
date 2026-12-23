import { apiClient } from '@/lib/api';
import { apiErrorMessage, writeOutcomeUnknown } from '@/lib/api-error';

/**
 * Self-service account deletion (C14, Google Play account deletion requirement).
 *
 * API contract (auth-fix, final): `DELETE /api/v1/auth/me` with a JSON body.
 *   204 — the account is closed and every session of it is revoked: sign out here too.
 *   400 PASSWORD_REQUIRED / PASSWORD_INCORRECT — no or wrong password (a 400, so no token refresh starts).
 *   403 REAUTH_REQUIRED — a Google-only account whose last sign-in is older than 10 minutes.
 *   403 ACCOUNT_DELETION_NOT_ALLOWED — a platform (Super Admin) account.
 *   409 ORG_OWNER_MUST_TRANSFER — the only administrator of an organization with other active members.
 *   409 ORG_HAS_OPEN_WORK — the only member of an organization with open bookings or payments; the
 *         message names them, so it is shown as it is.
 *   429 — more than 5 attempts in 15 minutes.
 *   No answer or a 5xx — unknown: the account is closed first and its files are removed after, so
 *         a slow or failed clean-up can follow a deletion that did happen.
 * A Google-only account has no password: it sends `{}` (password is optional in the DTO).
 */
export const DELETE_ACCOUNT_PATH = '/auth/me';

/** The machine-readable code of a failed API call, when the error envelope carries one. */
export function apiErrorCode(error: unknown): string | undefined {
  const code = (error as any)?.response?.data?.error?.code;
  return typeof code === 'string' ? code : undefined;
}

export async function deleteAccount(password?: string): Promise<void> {
  await apiClient.delete(DELETE_ACCOUNT_PATH, {
    data: password ? { password } : {},
    headers: { 'Content-Type': 'application/json' },
  });
}

export type DeletionProblem = {
  kind: 'transfer' | 'password' | 'reauth' | 'not-allowed' | 'rate-limited' | 'unknown' | 'other';
  title: string;
  body: string;
};

/** What to tell the person when deletion did not succeed. Only `unknown` may have deleted the account. */
export function deletionProblem(error: unknown): DeletionProblem {
  const status = (error as any)?.response?.status as number | undefined;
  switch (apiErrorCode(error)) {
    case 'ORG_OWNER_MUST_TRANSFER':
      return {
        kind: 'transfer',
        title: 'Transfer your organization first',
        body: 'You are the only administrator of an organization that has other members, so your account cannot be deleted yet. Make another member an administrator on the Team page first, or contact support if you cannot, then delete your account. Nothing was deleted.',
      };
    case 'PASSWORD_REQUIRED':
    case 'PASSWORD_INCORRECT':
      return { kind: 'password', title: 'Incorrect password', body: 'That password is not correct. Nothing was deleted.' };
    case 'REAUTH_REQUIRED':
      return {
        kind: 'reauth',
        title: 'Sign in with Google again',
        body: 'For your safety, sign in with Google again, then delete your account. Nothing was deleted.',
      };
    case 'ACCOUNT_DELETION_NOT_ALLOWED':
      return { kind: 'not-allowed', title: 'This account cannot be deleted here', body: 'Platform administrator accounts are not deleted from Settings. Nothing was deleted.' };
  }
  if (status === 429) {
    return { kind: 'rate-limited', title: 'Too many attempts', body: 'Wait 15 minutes, then try again. Nothing was deleted.' };
  }
  if (writeOutcomeUnknown(error)) {
    return {
      kind: 'unknown',
      title: 'We could not confirm the deletion',
      body: 'No clear answer came back, so your account may or may not have been deleted. Try again. If you are signed out and can no longer sign in, it was deleted.',
    };
  }
  return { kind: 'other', title: 'Account not deleted', body: apiErrorMessage(error, 'Your account could not be deleted. Try again.') };
}
