import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';
import { getToken, setToken, clearAuth, isTokenExpired } from '@/lib/auth';
import { publishSession } from '@/lib/session-channel';
import { singleFlight, writeKey } from '@/lib/single-flight';
import { writeRefusedByHandler } from '@/lib/api-error';
import { dropAttempt, idempotencyKeyFor, isIdempotentReplay, paymentKeyFor, repeatIsSafe, settleAttempt, takesKeyInBody } from '@/lib/idempotency-key';
import { announceRepeat } from '@/lib/repeat-notice';
import { signInAgain } from '@/lib/sign-in-again';
import { savedTyped } from '@/lib/unsaved';

// Default to the same-origin proxy (see next.config rewrites) so the app works
// on localhost AND through any tunnel/device without rebuilding when URLs rotate.
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? '/proxy-api';

// FIX-02: a single, shared refresh. Concurrent 401s (and the auth-provider's
// navigation gate) all await ONE in-flight refresh instead of each firing their
// own — this eliminates the race that intermittently bounced users to /login.
let refreshInFlight: Promise<string | null> | null = null;
let lastRefreshTransient = false;

/**
 * The refresh token rotates on every use and the cookie is shared by all tabs. Two
 * tabs presenting it at once end the session: the loser's 401 also clears the
 * cookie the winner just received. So refreshes, and the sign-out that revokes the
 * token, take turns across tabs. Bounded, because the holder may be a frozen tab.
 */
const SESSION_LOCK = 'uc:session-refresh';
const LOCK_WAIT_MS = 35_000;
export function withSessionLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return withStorageLease(fn);
  // AbortSignal.timeout is newer than Web Locks; without it the wait is simply not bounded.
  const options = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(LOCK_WAIT_MS) } : {};
  return locks.request(SESSION_LOCK, options, fn) as Promise<T>;
}

/**
 * The same turn-taking for browsers without Web Locks (Safari before 15.4, plain-HTTP
 * origins), as a best-effort lease in localStorage: claim, wait, and see whose claim
 * survived. A tab that dies holding it only delays the others until the lease lapses.
 */
const LEASE_MS = 10_000;
const LEASE_SETTLE_MS = 60;
async function withStorageLease<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof localStorage === 'undefined') return fn();
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const me = `${Date.now()}.${Math.random()}`;
  const giveUpAt = Date.now() + LOCK_WAIT_MS;
  let mine = false;
  try {
    while (!mine && Date.now() < giveUpAt) {
      const held = localStorage.getItem(SESSION_LOCK);
      if (!held || Number(held.split('|')[0]) < Date.now()) {
        localStorage.setItem(SESSION_LOCK, `${Date.now() + LEASE_MS}|${me}`);
        await pause(LEASE_SETTLE_MS);
        mine = localStorage.getItem(SESSION_LOCK)?.endsWith(`|${me}`) ?? false;
      }
      if (!mine) await pause(LEASE_SETTLE_MS + Math.random() * 200);
    }
  } catch {
    /* storage blocked: nothing to coordinate with */
  }
  try {
    return await fn();
  } finally {
    if (mine) {
      try { localStorage.removeItem(SESSION_LOCK); } catch {}
    }
  }
}

/**
 * True when an error says nothing about the session itself: no answer, a server
 * fault or a rate limit. The session may be perfectly valid, so it is not ended.
 */
export function isTransientFailure(error: unknown): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === undefined ? !!(error as { request?: unknown; name?: string })?.request || (error as { name?: string })?.name === 'TimeoutError' : status === 429 || status >= 500;
}

/** Whether the last failed refresh (a `null` result) was {@link isTransientFailure} rather than a refused session. */
export function refreshFailureWasTransient(): boolean {
  return lastRefreshTransient;
}

export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const before = getToken();
    lastRefreshTransient = false;
    try {
      return await withSessionLock(async () => {
        // Another tab refreshed while this one waited its turn and shared the result: no second rotation.
        const shared = getToken();
        if (shared && shared !== before && !isTokenExpired(shared)) return shared;
        // The refresh token lives in an httpOnly cookie the API sets (`uc_rt`, or
        // `__Host-uc_rt` in production). Page scripts cannot read it, which is the
        // point: it used to sit in localStorage where any XSS could lift it. The
        // browser talks to the API same-origin through /proxy-api, so the cookie
        // rides along on its own and the body stays empty.
        const { data } = await axios.post(`${API_URL}/auth/refresh`, {}, { withCredentials: true, timeout: 30_000 });
        const accessToken = data?.data?.accessToken ?? data?.accessToken;
        if (!accessToken) return null;
        setToken(accessToken);
        publishSession({ type: 'token', token: accessToken });
        try { localStorage.removeItem('refreshToken'); } catch {}
        return accessToken;
      });
    } catch (error) {
      lastRefreshTransient = isTransientFailure(error);
      return null;
    } finally {
      // allow the next distinct refresh cycle
      setTimeout(() => { refreshInFlight = null; }, 0);
    }
  })();
  return refreshInFlight;
}

export const apiClient = axios.create({
  baseURL: API_URL,
  timeout: 30_000,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

// Attach the access token on every request; a refresh under way decides which one that is.
apiClient.interceptors.request.use(async (config) => {
  if (typeof window !== 'undefined') {
    if (refreshInFlight && !isCredentialEndpoint(config.url)) await refreshInFlight;
    const token = getToken();
    if (token) config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

/**
 * Endpoints that establish or end a session, or redeem an emailed link. Their
 * 401 means "those credentials / that link are not valid", never "your access
 * token expired", so they must not trigger a refresh-and-retry or a bounce.
 * Every other /auth/* call (me, change-password, logout-all, verify-email
 * resend, Google link intent) is an ordinary authenticated request: skipping
 * the refresh for them failed those actions for anyone who had kept a page
 * open past the 15-minute access-token lifetime.
 */
const CREDENTIAL_ENDPOINTS = [
  '/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/google/exchange',
  '/auth/forgot-password', '/auth/reset-password', '/auth/verify-email/confirm', '/auth/otp/',
];

export function isCredentialEndpoint(url: string | undefined): boolean {
  const path = (url ?? '').split('?')[0];
  return CREDENTIAL_ENDPOINTS.some((endpoint) => (endpoint.endsWith('/') ? path.startsWith(endpoint) : path === endpoint));
}

/** The sign-in URL after a session truly ended: back to this page afterwards, with the reason shown. */
export function expiredSessionUrl(location: Pick<Location, 'pathname' | 'search'>): string {
  const returnTo = encodeURIComponent(location.pathname + location.search);
  return `/login?reason=session-expired&returnTo=${returnTo}`;
}

// Coalesce refresh for expired real sessions.
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    if (!original || isCredentialEndpoint(original.url) || !getToken()) return Promise.reject(error);
    if (error.response?.status === 401 && error.response?.data?.error?.message?.includes('Organization verification is not complete')) return Promise.reject(error);
    if (error.response?.status === 401 && !original._retry) {
      original._retry = true;
      // Coalesced refresh — shared with the auth-provider nav gate.
      const accessToken = await refreshAccessToken();
      if (accessToken) {
        original.headers.Authorization = `Bearer ${accessToken}`;
        return apiClient(original);
      }
      // The API could not answer: the session may be fine, so the page shows its own failure and can retry.
      if (refreshFailureWasTransient()) return Promise.reject(error);
      // The session ended while something was typed: the page stays, and this request goes on after signing in.
      const again = signInAgain();
      if (again) {
        original.headers.Authorization = `Bearer ${await again}`;
        return apiClient(original);
      }
      // Genuine auth failure (no/invalid refresh token). Redirect with returnTo so
      // the user resumes their page after re-login, instead of a silent bounce.
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        clearAuth({ expired: true });
        window.location.href = expiredSessionUrl(window.location);
      }
    }
    return Promise.reject(error);
  },
);

/**
 * N-FORM-1: duplicate submission, in two layers.
 *
 * In this tab, identical writes that overlap in time are joined, so a double
 * click (or a second effect pass) sends one request instead of two
 * (lib/single-flight.ts). That is politeness, not a guarantee: a second tab, a
 * retry after a token refresh or a flaky connection each send their own request.
 *
 * So every create also carries an `Idempotency-Key` the SERVER settles
 * (lib/idempotency-key.ts): the first request creates the record and every
 * duplicate of the same submit attempt gets that first response back. Every
 * screen gets both from the shared client — neither is a per-form fix.
 */
for (const method of ['post', 'put', 'patch'] as const) {
  const send = apiClient[method].bind(apiClient) as (
    url: string,
    data?: unknown,
    config?: AxiosRequestConfig,
  ) => Promise<AxiosResponse>;
  apiClient[method] = ((url: string, body?: unknown, config?: AxiosRequestConfig) => {
    const keyInBody = method === 'post' && takesKeyInBody(url) ? paymentKeyFor(url, body as object) : undefined;
    const data = keyInBody ? { ...(body as object), idempotencyKey: keyInBody } : body;
    const supplied = (config?.headers as Record<string, unknown> | undefined)?.['Idempotency-Key'];
    const idempotencyKey = typeof supplied === 'string' ? supplied : idempotencyKeyFor(method, url, data);
    // Kept on the config, so the retry after a token refresh replays the SAME
    // attempt instead of creating a second record.
    const withKey = idempotencyKey
      ? { ...config, headers: { ...config?.headers, 'Idempotency-Key': idempotencyKey } }
      : config;
    const key = keyInBody ?? idempotencyKey;
    const safe = !!key && repeatIsSafe(method, url, data);
    return singleFlight(writeKey(method, url, data), async () => {
      try {
        const response = await send(url, data, withKey);
        settleAttempt(url, key);
        savedTyped(url, data);
        if (safe && isIdempotentReplay(response)) announceRepeat();
        return response;
      } catch (error) {
        if (key && writeRefusedByHandler(error)) dropAttempt(key);
        // Read by `apiErrorMessage`: trying again is the right thing to do.
        if (safe) (error as { repeatIsSafe?: boolean }).repeatIsSafe = true;
        throw error;
      }
    });
  }) as typeof apiClient.post;
}
const sendDelete = apiClient.delete.bind(apiClient) as (
  url: string,
  config?: AxiosRequestConfig,
) => Promise<AxiosResponse>;
apiClient.delete = ((url: string, config?: AxiosRequestConfig) =>
  singleFlight(writeKey('delete', url, config?.data), async () => {
    const response = await sendDelete(url, config);
    settleAttempt(url);
    savedTyped(url, config?.data);
    return response;
  })) as typeof apiClient.delete;

export type ApiResponse<T> = { success: true; data: T } | { success: false; error: { code: string; message: string } };
