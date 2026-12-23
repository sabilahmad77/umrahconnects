import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailService } from './mail.service';

const link = 'http://localhost:3000/reset-password?token=abcdef123456';
const message = { to: 'aisha@example.test', subject: 'Reset', text: `Open ${link}` };

describe('MailService with MAIL_DRIVER=log', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function printed(env: string) {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.stubEnv('NODE_ENV', env);
    vi.stubEnv('MAIL_DRIVER', 'log');
    const mail = new MailService(new ConfigService());
    const result = await mail.send(message);
    return { result, output: write.mock.calls.map(([chunk]) => String(chunk)).join('') };
  }

  it('prints the whole link on a developer machine', async () => {
    const { result, output } = await printed('development');
    expect(result.delivered).toBe(true);
    expect(output).toContain(`to=${message.to}`);
    expect(output).toContain(link);
  });

  it('delivers and prints nothing in production', async () => {
    const { result, output } = await printed('production');
    expect(result.delivered).toBe(false);
    expect(output).not.toContain(message.to);
    expect(output).not.toContain(link);
  });
});
