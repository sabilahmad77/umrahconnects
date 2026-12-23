import { describe, expect, it, vi } from 'vitest';
import { AppLogger } from './app-logger';
import { redactText } from './redact';

describe('redactText', () => {
  it.each([
    ['550 5.1.1 <aisha.khan+hajj@example.co.uk>: User unknown', '550 5.1.1 <[email]>: User unknown'],
    ['Key (email)=(a@b.co) already exists.', 'Key (email)=([hidden]) already exists.'],
    ['Failing row contains (1, Aisha (Umm Ali), +97455123456).', 'Failing row contains ([hidden]).'],
    ['call +974 5512 3456 back', 'call [phone] back'],
    ['GET /reset-password?token=abcdef123&x=1', 'GET /reset-password?token=[hidden]&x=1'],
    ['Authorization: Bearer abcdefghijkl', 'Authorization: Bearer [hidden]'],
    ['jwt eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl', 'jwt [token]'],
    ['Invalid API Key provided: sk_test_123456789', 'Invalid API Key provided: [key]'],
    ['postgresql://uc_app:secret@uc-postgres:5432/db', 'postgresql://[hidden]@uc-postgres:5432/db'],
  ])('%s', (input, expected) => expect(redactText(input)).toBe(expected));

  it('keeps what an operator needs to find the request', () => {
    const line = '[dc812581-bbab-4aab-8aa0-4679f10a4067] POST /api/v1/uploads: connect ECONNREFUSED 127.0.0.1:5999 at 2026-12-23T12:05:05.529Z (/app/node_modules/.pnpm/nodemailer@10.6.7/index.js:69:17)';
    expect(redactText(line)).toBe(line);
  });
});

describe('AppLogger', () => {
  it('redacts messages, objects and stack traces', () => {
    const out: string[] = [];
    const keep = (chunk: unknown) => (out.push(String(chunk)), true);
    const spies = [vi.spyOn(process.stdout, 'write').mockImplementation(keep), vi.spyOn(process.stderr, 'write').mockImplementation(keep)];
    try {
      const logger = new AppLogger(['error', 'warn', 'log']);
      logger.warn('not sent to someone@example.com', 'Mail');
      logger.log({ to: 'someone@example.com' }, 'Mail');
      logger.error('failed for someone@example.com', 'Error: someone@example.com\n    at x (y.js:1:1)', 'Mail');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(out.join('')).toContain('[email]');
    expect(out.join('')).toContain('y.js:1:1');
    expect(out.join('')).not.toContain('someone');
  });
});
