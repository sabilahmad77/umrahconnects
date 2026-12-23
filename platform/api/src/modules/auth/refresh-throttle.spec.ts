import { describe, expect, it } from 'vitest';
import { REFRESH_PER_IP_LIMIT, REFRESH_PER_TOKEN_LIMIT, refreshTracker } from './refresh-throttle';

describe('refresh throttle key (R7)', () => {
  const req = (over: Record<string, any>) => ({ ip: '203.0.113.9', headers: {}, body: {}, ...over });

  it('keys on IP + token, so sessions behind one address do not share a bucket', () => {
    const a = refreshTracker(req({ body: { refreshToken: 'a'.repeat(64) } }));
    const b = refreshTracker(req({ body: { refreshToken: 'b'.repeat(64) } }));
    expect(a).not.toBe(b);
    expect(a.startsWith('203.0.113.9|rt:')).toBe(true);
  });

  it('never stores the raw token', () => {
    const token = 'secret-refresh-token-value-0123456789';
    expect(refreshTracker(req({ body: { refreshToken: token } }))).not.toContain(token);
  });

  it('uses the trusted client IP when the proxy supplied one', () => {
    expect(refreshTracker(req({ clientIp: '198.51.100.4', body: { refreshToken: 'x'.repeat(40) } }))).toMatch(/^198\.51\.100\.4\|/);
  });

  it('reads the cookie when the body has no token, under either cookie name', () => {
    const fromBody = refreshTracker(req({ body: { refreshToken: 'c'.repeat(40) } }));
    expect(refreshTracker(req({ headers: { cookie: `uc_rt=${'c'.repeat(40)}` } }))).toBe(fromBody);
    expect(refreshTracker(req({ headers: { cookie: `__Host-uc_rt=${'c'.repeat(40)}` } }))).toBe(fromBody);
  });

  it('gives token-less requests one bucket per IP', () => {
    expect(refreshTracker(req({}))).toBe('203.0.113.9|rt:none');
  });

  it('keeps the per-session rate and raises the per-IP ceiling tenfold', () => {
    expect(REFRESH_PER_TOKEN_LIMIT).toBe(60);
    expect(REFRESH_PER_IP_LIMIT).toBe(600);
  });
});
