import { describe, expect, it, vi } from 'vitest';
import { AuthController } from './auth.controller';
import { isNativeClient } from './session-cookie';
import { isSameSiteRequest } from './same-site.guard';

const tokens = { accessToken: 'a', refreshToken: 'r', expiresIn: 900 };

function controller(inBody: string) {
  const auth = { refreshTtlSeconds: 60, login: vi.fn(async () => tokens) };
  const config = { get: (key: string, fallback?: string) => (key === 'AUTH_REFRESH_TOKEN_IN_BODY' ? inBody : fallback) };
  return new AuthController(auth as any, {} as any, config as any);
}

async function login(headers: Record<string, string>, inBody = 'false') {
  const cookies: Array<{ name: string; httpOnly?: boolean }> = [];
  const cleared: string[] = [];
  const res = {
    cookie: (name: string, _: string, opts: { httpOnly?: boolean }) => cookies.push({ name, httpOnly: opts.httpOnly }),
    clearCookie: (name: string) => cleared.push(name),
  };
  const out = await controller(inBody).login({} as any, { headers, ip: '127.0.0.1' } as any, res as any);
  return { data: out.data as Record<string, unknown>, cookies, cleared };
}

describe('refresh token delivery', () => {
  it('a native client gets the refresh token in the body and no cookie', async () => {
    const { data, cookies, cleared } = await login({ 'x-uc-client': 'native' });
    expect(data.refreshToken).toBe('r');
    expect(cookies).toEqual([]);
    expect(cleared).toEqual([]);
  });

  it('a browser gets only the httpOnly cookie', async () => {
    const { data, cookies } = await login({ origin: 'https://umrahconnect.io' });
    expect(data.refreshToken).toBeUndefined();
    expect(cookies).toEqual([{ name: 'uc_rt', httpOnly: true }]);
  });

  it('a page script cannot pass for native: the browser adds Origin', async () => {
    const { data } = await login({ 'x-uc-client': 'native', origin: 'https://umrahconnect.io' });
    expect(data.refreshToken).toBeUndefined();
    expect(isNativeClient({ headers: { 'x-uc-client': 'native', origin: 'x' } } as any)).toBe(false);
  });

  // R9 case 1: a browser that leaves out Origin still sends Sec-Fetch-*, which scripts cannot remove.
  it.each([
    [{ 'sec-fetch-site': 'same-origin' }],
    [{ 'sec-fetch-mode': 'cors' }],
    [{ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }],
  ])('a browser-like request with %o and X-UC-Client: native gets no body token', async (browser) => {
    const { data, cookies } = await login({ 'x-uc-client': 'native', ...browser });
    expect(data.refreshToken).toBeUndefined();
    expect(cookies).toEqual([{ name: 'uc_rt', httpOnly: true }]);
  });

  // R9 case 2: React Native replays cookies it stored; onboarding used to set one on every client.
  it('a native client that sends a stale refresh cookie gets the body token and the cookie cleared', async () => {
    const { data, cookies, cleared } = await login({ 'x-uc-client': 'native', cookie: 'uc_rt=stale-token-value' });
    expect(data.refreshToken).toBe('r');
    expect(cookies).toEqual([]);
    expect(cleared).toEqual(['uc_rt']);
  });
});

describe('cross-site guard (R6)', () => {
  const origins = { list: ['https://umrahconnect.io'] };
  const req = (headers: Record<string, string>) => ({ headers }) as any;

  it('accepts our own origin, with or without Sec-Fetch-Site', () => {
    expect(isSameSiteRequest(req({ origin: 'https://umrahconnect.io' }), origins)).toBe(true);
    expect(isSameSiteRequest(req({ origin: 'https://umrahconnect.io/', 'sec-fetch-site': 'same-origin' }), origins)).toBe(true);
  });

  it('refuses any other origin, even one that claims same-origin', () => {
    expect(isSameSiteRequest(req({ origin: 'https://evil.example' }), origins)).toBe(false);
    expect(isSameSiteRequest(req({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }), origins)).toBe(false);
    expect(isSameSiteRequest(req({ origin: 'https://umrahconnect.io.evil.example' }), origins)).toBe(false);
  });

  it('accepts Origin: null only from a same-origin page (no-referrer pages such as /reset-password)', () => {
    expect(isSameSiteRequest(req({ origin: 'null', 'sec-fetch-site': 'same-origin' }), origins)).toBe(true);
    expect(isSameSiteRequest(req({ origin: 'null' }), origins)).toBe(false);
    expect(isSameSiteRequest(req({ origin: 'null', 'sec-fetch-site': 'cross-site' }), origins)).toBe(false);
  });

  it('accepts non-browser callers without Origin, unless Sec-Fetch-Site says cross-site', () => {
    expect(isSameSiteRequest(req({}), origins)).toBe(true);
    expect(isSameSiteRequest(req({ 'x-uc-client': 'native' }), origins)).toBe(true);
    expect(isSameSiteRequest(req({ 'sec-fetch-site': 'none' }), origins)).toBe(true);
    expect(isSameSiteRequest(req({ 'sec-fetch-site': 'cross-site' }), origins)).toBe(false);
    expect(isSameSiteRequest(req({ 'sec-fetch-site': 'same-site' }), origins)).toBe(false);
  });

  it('honours CORS_ORIGIN_REGEX', () => {
    const withPattern = { list: [], pattern: /^https:\/\/[a-z0-9-]+\.preview\.example$/ };
    expect(isSameSiteRequest(req({ origin: 'https://pr-12.preview.example' }), withPattern)).toBe(true);
    expect(isSameSiteRequest(req({ origin: 'https://pr-12.preview.example.evil' }), withPattern)).toBe(false);
  });
});
