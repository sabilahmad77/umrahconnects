import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailService } from './mail.service';

const service = (env: Record<string, string>) =>
  new MailService({ get: (key: string, fallback?: string) => env[key] ?? fallback } as unknown as ConfigService);
const message = { to: 'someone@example.test', subject: 'Confirm', text: 'http://localhost:3000/verify-email?token=abc123' };

describe('development mail', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prints a link that can be opened', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    expect(await service({ NODE_ENV: 'development', MAIL_DRIVER: 'log' }).send(message)).toMatchObject({ delivered: true, driver: 'log' });
    expect(out.mock.calls.join('')).toContain('/verify-email?token=abc123');
  });

  it('is never used in production', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    expect(await service({ NODE_ENV: 'production', MAIL_DRIVER: 'log' }).send(message)).toMatchObject({ delivered: false, driver: 'none' });
    expect(out.mock.calls.join('')).not.toContain('abc123');
  });
});
