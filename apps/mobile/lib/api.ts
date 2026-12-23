import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { API_URL } from './config';
import { addsRecord, type Attempt, createAttempts, keyGoesInBody, repeatNeedsNotice } from './pure/attempts';
import { readRefreshAnswer } from './pure/refresh';
import { singleFlight } from './pure/single-flight';
import { currentAccessToken, loadTokens, saveAttempts, saveTokens, sessionGeneration } from './session';

/**
 * Every API call goes through `apiClient`. Its base URL is the one resolved in
 * lib/config.ts; refresh and logout use a second, interceptor-free client on the
 * SAME base URL, so a session is never refreshed against a different server.
 */
/** `X-UC-Client` asks the API for the refresh token in the body: an app has no httpOnly cookie. */
const CLIENT_HEADERS = { 'Content-Type': 'application/json', 'X-UC-Client': 'native' };

export const apiClient = axios.create({
  baseURL: API_URL,
  timeout: 20_000,
  headers: CLIENT_HEADERS,
});

const authClient = axios.create({
  baseURL: API_URL,
  timeout: 20_000,
  headers: CLIENT_HEADERS,
});

/** Endpoints whose 401 means "wrong input", not "expired session". */
const NO_REFRESH = ['/auth/login', '/auth/refresh', '/auth/logout', '/auth/register', '/auth/google/exchange', '/auth/forgot-password'];

/** New records whose answer never came: sending them again uses the same key, so the server saves them once. */
export const attempts = createAttempts(undefined, undefined, saveAttempts);
type WithAttempt = { _attempt?: Attempt };

let onRepeat: (() => void) | null = null;
/** Called when the server says that a record had already been saved by an earlier try. */
export function setRepeatHandler(handler: (() => void) | null) {
  onRepeat = handler;
}

let onSessionExpired: (() => void) | null = null;
/** The auth store registers how to end the session when it can no longer be refreshed. */
export function setSessionExpiredHandler(handler: (() => void) | null) {
  onSessionExpired = handler;
}

class RefreshRejected extends Error {}

/** One refresh at a time: refresh tokens rotate, so parallel refreshes would revoke each other. */
const refreshAccessToken = singleFlight(async (): Promise<string> => {
  const tokens = await loadTokens();
  if (!tokens?.refreshToken) throw new RefreshRejected('no refresh token');
  const generation = sessionGeneration();
  try {
    const res = await authClient.post('/auth/refresh', { refreshToken: tokens.refreshToken });
    // Signed out while this was in the air: saving now would undo the sign-out.
    if (generation !== sessionGeneration()) throw new Error('signed out during refresh');
    // The token just sent is spent once the server rotates it, so an answer without a new one is a rejection.
    const next = readRefreshAnswer(res.data);
    if (!next.ok) {
      // The reason only; token values are never logged.
      console.warn(`[auth] refresh answer rejected: ${next.reason}`);
      throw new RefreshRejected(`incomplete refresh response: ${next.reason}`);
    }
    await saveTokens({ accessToken: next.accessToken, refreshToken: next.refreshToken });
    return next.accessToken;
  } catch (err) {
    // A newer session must not end because of how this older refresh turned out.
    if (generation !== sessionGeneration()) throw new Error('signed out during refresh');
    const status = (err as AxiosError)?.response?.status;
    // The server answered "no": the session is over. A network failure is not a rejection.
    if (err instanceof RefreshRejected || status === 400 || status === 401 || status === 403) {
      throw new RefreshRejected('refresh rejected');
    }
    throw err;
  }
});

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = currentAccessToken();
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig & WithAttempt) => {
  const path = config.url ?? '';
  // A request sent again after a renewed session comes through here a second time, key included.
  if (config.method !== 'post' || config._attempt || !addsRecord(path)) return config;
  if (keyGoesInBody(path)) {
    const { idempotencyKey, ...body } = (config.data ?? {}) as Record<string, unknown>;
    config._attempt = attempts.start(path, body, idempotencyKey as string | undefined);
    config.data = { ...body, idempotencyKey: config._attempt.key };
  } else {
    config._attempt = attempts.start(path, config.data, (config.headers.get('Idempotency-Key') as string | null) ?? undefined);
    config.headers.set('Idempotency-Key', config._attempt.key);
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => {
    const attempt = (response.config as WithAttempt)._attempt;
    if (attempt) {
      attempts.answered(attempt, response.status);
      if (response.headers['idempotent-replay'] === 'true' && repeatNeedsNotice(attempt.path)) onRepeat?.();
    }
    return response;
  },
  async (error: AxiosError) => {
    const original = error.config as (InternalAxiosRequestConfig & WithAttempt & { _retried?: boolean }) | undefined;
    if (original?._attempt) {
      attempts.answered(original._attempt, error.response?.status, (error.response?.data as { error?: { code?: string } } | undefined)?.error?.code);
    }
    const path = original?.url ?? '';
    if (
      !original ||
      error.response?.status !== 401 ||
      original._retried ||
      NO_REFRESH.some((p) => path.startsWith(p)) ||
      !currentAccessToken()
    ) {
      return Promise.reject(error);
    }
    original._retried = true;
    try {
      const accessToken = await refreshAccessToken();
      original.headers.set('Authorization', `Bearer ${accessToken}`);
      return apiClient(original);
    } catch (refreshError) {
      if (refreshError instanceof RefreshRejected) {
        (error as { sessionEnded?: boolean }).sessionEnded = true;
        onSessionExpired?.();
      }
      return Promise.reject(error);
    }
  },
);

/** `GET /auth/me` for a session that is not (yet) the one this device uses. */
export async function readProfileOf(accessToken: string): Promise<unknown> {
  const res = await authClient.get('/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
  return res.data?.data;
}

/**
 * `POST /auth/logout` with the refresh token this device holds. Best effort:
 * local sign-out happens regardless.
 */
export async function revokeRefreshToken(refreshToken: string | null): Promise<void> {
  try {
    await authClient.post('/auth/logout', refreshToken ? { refreshToken } : {}, { timeout: 8_000 });
  } catch {
    // Offline or already revoked; the token is deleted from the device either way.
  }
}

export type ApiErrorKind = 'network' | 'forbidden' | 'unauthorized' | 'notFound' | 'validation' | 'unavailable' | 'server' | 'unknown';

export interface ApiErrorInfo {
  kind: ApiErrorKind;
  status?: number;
  code?: string;
  message: string;
  details?: unknown;
}

/** A user-facing description of a failed request. */
export function describeApiError(error: unknown): ApiErrorInfo {
  const e = error as AxiosError<{ error?: { code?: string; message?: string | string[]; details?: unknown } }> & { sessionEnded?: boolean };
  const once = !!(e?.config as WithAttempt | undefined)?._attempt;
  const response = e?.response;
  if (!response) {
    if (e?.request || e?.code === 'ECONNABORTED' || e?.message === 'Network Error') {
      if (once) return { kind: 'network', message: 'No answer from the server, so this may or may not be saved. Check your connection and send it again as it is: it will not be saved twice.' };
      return { kind: 'network', message: 'Could not reach the Umrah Connect server. Check your connection and try again.' };
    }
    return { kind: 'unknown', message: 'Something went wrong. Please try again.' };
  }
  const body = response.data?.error;
  const raw = Array.isArray(body?.message) ? body?.message.join('\n') : body?.message;
  const status = response.status;
  const base = { status, code: body?.code, details: body?.details };
  if (status === 403) return { ...base, kind: 'forbidden', message: raw || 'Your account does not have access to this.' };
  if (e.sessionEnded) return { ...base, kind: 'unauthorized', message: 'Your session had ended, so this did not go through. Sign in, then try again.' };
  if (status === 401) return { ...base, kind: 'unauthorized', message: raw || 'Please sign in again.' };
  if (status === 404) return { ...base, kind: 'notFound', message: raw || 'This item no longer exists.' };
  if (status === 400 || status === 409 || status === 422) return { ...base, kind: 'validation', message: raw || 'Please check the details and try again.' };
  if (status === 429) return { ...base, kind: 'validation', message: raw || 'Too many attempts. Wait a moment and try again.' };
  if (status === 503) return { ...base, kind: 'unavailable', message: raw || 'This service is temporarily unavailable.' };
  if (status >= 500) return { ...base, kind: 'server', message: once ? 'The server could not complete this request. Try again shortly: it will not be saved twice.' : 'The server could not complete this request. Try again shortly.' };
  return { ...base, kind: 'unknown', message: raw || 'Something went wrong. Please try again.' };
}

export type ApiResponse<T> =
  | { success: true; data: T }
  | { success: false; error: { code: string; message: string } };
