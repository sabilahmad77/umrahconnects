import * as WebBrowser from 'expo-web-browser';
import { apiClient } from './api';
import { API_URL } from './config';
import {
  googleAvailability, googleErrorMessage, googleNeedsTerms, googleStartUrl, googleWasCancelled, MOBILE_REDIRECT_URI, parseMobileCallback, type GoogleAvailability, type GoogleOutcome,
} from './pure/google-callback';
import { tokensFromResponse, type Tokens } from './session';

export async function fetchGoogleAvailability(): Promise<GoogleAvailability> {
  try {
    const res = await apiClient.get('/auth/google/status', { timeout: 8_000 });
    // Written out literally: Expo only inlines static `process.env.EXPO_PUBLIC_*` references.
    return googleAvailability(res.data?.data, process.env.EXPO_PUBLIC_GOOGLE_MOBILE_HANDOFF === 'enabled');
  } catch {
    return { kind: 'unknown' };
  }
}

export type GoogleResult =
  | { kind: 'session'; tokens: Tokens; outcome: GoogleOutcome | null }
  | { kind: 'cancelled' }
  /** Google would create a new account: the person must accept the terms and start again. */
  | { kind: 'terms-required' }
  | { kind: 'failed'; message: string };

/**
 * Runs Google Sign-In in the system auth session (ASWebAuthenticationSession /
 * Custom Tabs). The API and the web callback page hand a single-use, 2-minute
 * ticket back to `umrahconnect://auth/google`; it is exchanged here exactly once.
 */
export async function signInWithGoogle(acceptTerms = false): Promise<GoogleResult> {
  const result = await WebBrowser.openAuthSessionAsync(googleStartUrl(API_URL, { acceptTerms }), MOBILE_REDIRECT_URI, {
    preferEphemeralSession: true,
  });
  if (result.type !== 'success') return { kind: 'cancelled' };
  const { ticket, outcome, error } = parseMobileCallback(result.url);
  if (googleNeedsTerms(error)) return { kind: 'terms-required' };
  if (googleWasCancelled(error)) return { kind: 'cancelled' };
  if (error || !ticket) return { kind: 'failed', message: googleErrorMessage(error) };
  const res = await apiClient.post('/auth/google/exchange', { ticket });
  const tokens = tokensFromResponse(res.data);
  if (!tokens) return { kind: 'failed', message: 'The sign-in response was incomplete. Please try again.' };
  return { kind: 'session', tokens, outcome };
}
