import { afterEach, describe, expect, it, vi } from 'vitest';

async function policy(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.resetModules();
  const config = (await import('../next.config.mjs')).default as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
  const global = (await config.headers()).find((rule) => rule.source === '/(.*)')!;
  const value = global.headers.find((h) => h.key === 'Content-Security-Policy')!.value;
  return Object.fromEntries(value.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));
}

describe('Content-Security-Policy', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('production allows Stripe.js as documented and nothing for development', async () => {
    const csp = await policy({ NODE_ENV: 'production', API_PROXY_ORIGIN: 'https://api.umrahconnect.io' });
    expect(csp['script-src']).toEqual(expect.arrayContaining(['https://js.stripe.com', 'https://*.js.stripe.com']));
    expect(csp['script-src']).not.toContain("'unsafe-eval'");
    expect(csp['connect-src']).toEqual(expect.arrayContaining(["'self'", 'https://api.stripe.com']));
    expect(csp['connect-src'].join(' ')).not.toContain('ws:');
    expect(csp['frame-src']).toEqual(expect.arrayContaining(['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com']));
    expect(csp['img-src'].join(' ')).not.toContain('localhost');
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'self'"]);
    expect(csp['form-action']).toEqual(["'self'"]);
  });

  it('allows the configured media host and an absolute browser API origin', async () => {
    const csp = await policy({ NODE_ENV: 'production', API_PROXY_ORIGIN: 'https://api.umrahconnect.io', S3_PUBLIC_MEDIA_HOST: 'media.example.com', NEXT_PUBLIC_API_URL: 'https://api.example.com/api/v1' });
    expect(csp['img-src']).toContain('https://media.example.com');
    expect(csp['connect-src']).toContain('https://api.example.com');
  });

  it('development adds what the dev server needs', async () => {
    const csp = await policy({ NODE_ENV: 'development' });
    expect(csp['script-src']).toContain("'unsafe-eval'");
    expect(csp['connect-src']).toContain('ws://localhost:*');
  });
});
