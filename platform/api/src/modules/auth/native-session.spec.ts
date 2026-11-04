import { describe, expect, it, vi } from 'vitest';
import { AuthController } from './auth.controller';
import { isNativeClient } from './session-cookie';

const tokens = { accessToken: 'a', refreshToken: 'r', expiresIn: 900 };

function controller(inBody: string) {
  const auth = { refreshTtlSeconds: 60, login: vi.fn(async () => tokens) };
  const config = { get: (key: string, fallback?: string) => (key === 'AUTH_REFRESH_TOKEN_IN_BODY' ? inBody : fallback) };
  return new AuthController(auth as any, {} as any, config as any);
}

async function login(headers: Record<string, string>, inBody = 'false') {
  const cookies: Array<{ name: string; httpOnly?: boolean }> = [];
  const res = { cookie: (name: string, _: string, opts: { httpOnly?: boolean }) => cookies.push({ name, httpOnly: opts.httpOnly }) };
  const out = await controller(inBody).login({} as any, { headers, ip: '127.0.0.1' } as any, res as any);
  return { data: out.data as Record<string, unknown>, cookies };
}

describe('refresh token delivery', () => {
  it('a native client gets the refresh token in the body and no cookie', async () => {
    const { data, cookies } = await login({ 'x-uc-client': 'native' });
    expect(data.refreshToken).toBe('r');
    expect(cookies).toEqual([]);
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
});
