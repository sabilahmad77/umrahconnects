/**
 * Account deletion (`DELETE /auth/me` with `{ password }`) and the sign-up terms.
 * Store policy requires an in-app way to delete the account and a web page that does the same.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */

/** The public page for deleting an account without the app (listed in the store entry too). */
export const PUBLIC_ACCOUNT_DELETE_URL = 'https://umrahconnect.io/account/delete';

/** The website's deletion page for this build's web origin, or the public one when the build has none. */
export function accountDeletionWebUrl(webOrigin: string | null | undefined): string {
  const web = (webOrigin ?? '').trim().replace(/\/+$/, '');
  return web ? `${web}/account/delete` : PUBLIC_ACCOUNT_DELETE_URL;
}

export type DeletionOutcome =
  | { kind: 'deleted' }
  | { kind: 'transfer-ownership'; message: string }
  | { kind: 'wrong-password'; message: string }
  /** A Google-only account whose last sign-in is older than 10 minutes: sign in with Google again, then retry. */
  | { kind: 'reauth-required'; message: string }
  | { kind: 'not-allowed'; message: string }
  | { kind: 'rate-limited'; message: string }
  | { kind: 'failed' };

export const OWNER_MUST_TRANSFER_MESSAGE =
  'You own an organization on Umrah Connect. Transfer ownership to another member on the website first, then delete your account.';
export const WRONG_PASSWORD_MESSAGE = 'That password is incorrect. Check it and try again.';
export const REAUTH_REQUIRED_MESSAGE = 'For your security, sign in with Google again, then delete your account.';
export const DELETION_NOT_ALLOWED_MESSAGE =
  'This is a platform administrator account, so it cannot be deleted in the app. Contact Umrah Connect support.';
export const DELETION_RATE_LIMITED_MESSAGE = 'Too many attempts. Wait 15 minutes and try again.';

/**
 * What the screen does with the server's answer (`DELETE /auth/me`). Only a 2xx deletes
 * anything on this device. The wrong-password answers are 400, never 401, so they cannot
 * start a token refresh.
 */
export function deletionOutcome(status: number | undefined, code?: string | null): DeletionOutcome {
  if (typeof status === 'number' && status >= 200 && status < 300) return { kind: 'deleted' };
  if (status === 409 && code === 'ORG_OWNER_MUST_TRANSFER') return { kind: 'transfer-ownership', message: OWNER_MUST_TRANSFER_MESSAGE };
  if (status === 400 && (code === 'PASSWORD_INCORRECT' || code === 'PASSWORD_REQUIRED')) return { kind: 'wrong-password', message: WRONG_PASSWORD_MESSAGE };
  if (status === 403 && code === 'REAUTH_REQUIRED') return { kind: 'reauth-required', message: REAUTH_REQUIRED_MESSAGE };
  if (status === 403 && code === 'ACCOUNT_DELETION_NOT_ALLOWED') return { kind: 'not-allowed', message: DELETION_NOT_ALLOWED_MESSAGE };
  if (status === 429) return { kind: 'rate-limited', message: DELETION_RATE_LIMITED_MESSAGE };
  return { kind: 'failed' };
}

/**
 * The body of `DELETE /auth/me`. An account with a password sends it, and an empty box sends
 * nothing (null). A Google-only account has no password and sends an explicit `{}`.
 */
export function deletionBody(password: string, hasPassword = true): { password: string } | Record<string, never> | null {
  if (!hasPassword) return {};
  return password ? { password } : null;
}

export interface SignupInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone?: string;
  acceptedTerms: boolean;
}

/** The `POST /auth/register` body. Terms must be accepted on screen first: the app never sends `acceptTerms` on someone's behalf. */
export function signupBody(input: SignupInput) {
  if (!input.acceptedTerms) return null;
  const phone = (input.phone ?? '').replace(/[\s-]/g, '');
  return {
    email: input.email.trim(),
    password: input.password,
    firstName: input.firstName,
    lastName: input.lastName,
    ...(phone ? { phone } : {}),
    acceptTerms: true as const,
  };
}

/** Terms and privacy pages on the website. */
export function legalPages(webOrigin: string | null | undefined) {
  const web = (webOrigin ?? '').trim().replace(/\/+$/, '') || 'https://umrahconnect.io';
  return { terms: `${web}/terms`, privacy: `${web}/privacy` };
}
