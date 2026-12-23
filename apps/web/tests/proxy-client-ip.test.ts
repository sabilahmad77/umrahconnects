import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { config, proxy } from '../proxy';

/** Headers the API would receive after the proxy ran. */
function forwarded(headers: Record<string, string>) {
  const response = proxy(new NextRequest('https://umrahconnect.io/proxy-api/auth/login', { headers }));
  const names = (response.headers.get('x-middleware-override-headers') ?? '').split(',');
  return (name: string) => (names.includes(name) ? response.headers.get(`x-middleware-request-${name}`) : null);
}

describe('client address passed to the API', () => {
  beforeEach(() => {
    vi.stubEnv('PROXY_SHARED_SECRET', 'the-secret');
    vi.stubEnv('VERCEL', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses the address Vercel sets', () => {
    vi.stubEnv('VERCEL', '1');
    const get = forwarded({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1' });
    expect(get('x-vercel-forwarded-for')).toBe('203.0.113.9');
    expect(get('x-uc-proxy-secret')).toBe('the-secret');
  });

  it('falls back to x-forwarded-for on Vercel when x-real-ip is missing', () => {
    vi.stubEnv('VERCEL', '1');
    expect(forwarded({ 'x-forwarded-for': '203.0.113.9' })('x-vercel-forwarded-for')).toBe('203.0.113.9');
  });

  it('ignores x-real-ip on other hosts, where a client could send it', () => {
    const get = forwarded({ 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '203.0.113.9' });
    expect(get('x-vercel-forwarded-for')).toBe('203.0.113.9');
  });

  it('takes the entry added by the nearest proxy, not one the client prepended', () => {
    expect(forwarded({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })('x-vercel-forwarded-for')).toBe('203.0.113.9');
  });

  it('never forwards a secret or address header the client supplied', () => {
    const forged = { 'x-uc-proxy-secret': 'guess', 'x-vercel-forwarded-for': '6.6.6.6' };
    const withoutAddress = forwarded(forged);
    expect(withoutAddress('x-uc-proxy-secret')).toBeNull();
    expect(withoutAddress('x-vercel-forwarded-for')).toBeNull();

    vi.stubEnv('PROXY_SHARED_SECRET', '');
    const withoutSecret = forwarded({ ...forged, 'x-forwarded-for': '203.0.113.9' });
    expect(withoutSecret('x-uc-proxy-secret')).toBeNull();
    expect(withoutSecret('x-vercel-forwarded-for')).toBeNull();
  });

  it('runs for every letter case the rewrite accepts', () => {
    const matcher = new RegExp(`^${config.matcher[0].replace('/:path*', '(/.*)?')}$`);
    for (const path of ['/proxy-api/auth/login', '/PROXY-API/auth/login', '/Proxy-Api']) expect(path).toMatch(matcher);
    expect('/login').not.toMatch(matcher);
  });
});
