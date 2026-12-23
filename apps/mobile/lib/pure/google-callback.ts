/**
 * Google Sign-In on mobile, the parts that need no React Native.
 *
 * Flow: the app opens `${api}/auth/google/start?returnTo=/auth/mobile` in an auth
 * session browser. The API runs the OIDC flow and redirects to the web
 * `/auth/callback#ticket=…&returnTo=/auth/mobile`. For that returnTo the web page
 * does not spend the ticket; it forwards the fragment to
 * `umrahconnect://auth/google#ticket=…`, which closes the auth session. The app
 * then posts the ticket to `/auth/google/exchange`.
 */
export const MOBILE_RETURN_TO = '/auth/mobile';
export const MOBILE_REDIRECT_URI = 'umrahconnect://auth/google';

export type GoogleOutcome = 'created' | 'linked' | 'linked_password_removed';

/**
 * `acceptTerms` is sent only after the person ticks the terms box. The API needs it before
 * Google may create a new account; signing in to an existing one does not.
 */
export function googleStartUrl(apiUrl: string, opts: { acceptTerms?: boolean } = {}): string {
  const base = `${apiUrl.replace(/\/+$/, '')}/auth/google/start?returnTo=${encodeURIComponent(MOBILE_RETURN_TO)}`;
  return opts.acceptTerms === true ? `${base}&acceptTerms=true` : base;
}

/** The API's answer when Google would create a new account and the terms were not accepted. */
export const GOOGLE_TERMS_REQUIRED = 'google_terms_required';
export function googleNeedsTerms(error: string | null | undefined): boolean {
  return error === GOOGLE_TERMS_REQUIRED;
}
/** The person closed or cancelled Google's own screen: not an error to show. */
export function googleWasCancelled(error: string | null | undefined): boolean {
  return error === 'google_cancelled';
}

/** What to say for the API's other codes (GoogleErrorCode in auth/google.service.ts). */
const GOOGLE_ERROR_MESSAGE: ReadonlyMap<string, string> = new Map(Object.entries({
  google_unavailable: "Google sign-in isn't available right now. Use your email and password.",
  google_state: 'This Google sign-in expired. Please try again.',
  google_email_unverified: 'Google has not verified the email on that account. Verify it with Google, or use your email and password.',
  google_account_ambiguous: 'More than one account uses this email. Sign in with your email and password.',
  google_privileged_account: 'Platform accounts cannot sign in with Google. Use your email and password.',
  google_account_disabled: 'This account is not active. Contact support.',
}));
export function googleErrorMessage(error: string | null | undefined): string {
  return GOOGLE_ERROR_MESSAGE.get(error ?? '') ?? 'Google sign-in could not be completed. Please try again.';
}
export const GOOGLE_TERMS_MESSAGE = 'To create an account with Google, accept the Terms of Service and Privacy Policy, then continue with Google again.';

/** "Continue with Google" works only when the server offers it and the terms box is ticked. */
export function googleButtonDisabled(availability: GoogleAvailability | null, termsAccepted: boolean): boolean {
  return availability?.kind !== 'available' || !termsAccepted;
}

/** Reads `ticket` and `outcome` from the redirect URL (fragment preferred, query accepted). Malformed values are dropped. */
export function parseMobileCallback(url: string): { ticket: string | null; outcome: GoogleOutcome | null; error: string | null } {
  if (typeof url !== 'string' || !url.startsWith(MOBILE_REDIRECT_URI)) return { ticket: null, outcome: null, error: null };
  const hashIndex = url.indexOf('#');
  const queryIndex = url.indexOf('?');
  const raw = hashIndex >= 0 ? url.slice(hashIndex + 1) : queryIndex >= 0 ? url.slice(queryIndex + 1) : '';
  const params = new URLSearchParams(raw);
  const ticket = params.get('ticket');
  const outcome = params.get('outcome');
  const error = params.get('error');
  return {
    ticket: ticket && /^[\w-]{20,200}$/.test(ticket) ? ticket : null,
    outcome: outcome === 'created' || outcome === 'linked' || outcome === 'linked_password_removed' ? outcome : null,
    error: error && /^[a-z_]{1,64}$/.test(error) ? error : null,
  };
}

export type GoogleAvailability =
  | { kind: 'available'; stub: boolean }
  | { kind: 'disabled' }
  | { kind: 'web-only' }
  | { kind: 'unknown' };

/**
 * Interprets `GET /auth/google/status` (`{ enabled, mode }`).
 *
 * `handoffEnabled` is the build-time opt-in (EXPO_PUBLIC_GOOGLE_MOBILE_HANDOFF=enabled).
 * The ticket travels through the custom `umrahconnect://` scheme, which any app can
 * register, so app sign-in with Google stays off until it returns through verified
 * App Links / Universal Links (red-team N1). The web callback has the matching switch.
 */
export function googleAvailability(status: unknown, handoffEnabled: boolean): GoogleAvailability {
  const s = status as { enabled?: unknown; mode?: unknown } | null;
  if (!s || typeof s !== 'object' || typeof s.enabled !== 'boolean') return { kind: 'unknown' };
  if (!s.enabled) return { kind: 'disabled' };
  if (!handoffEnabled) return { kind: 'web-only' };
  return { kind: 'available', stub: s.mode === 'local-stub' };
}
