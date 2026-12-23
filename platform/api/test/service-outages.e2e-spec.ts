// What people get when a service the API depends on is refusing connections: an answer that says
// "try again", nothing half-saved, and no personal data in the log.
import { AddressInfo, createServer, Server } from 'net';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { bearer, buildWorld, World } from './fixtures';
import { MailNotDeliveredError, MailService } from '../src/modules/mail/mail.service';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { StripeProvider } from '../src/modules/payments/providers/stripe.provider';
import { StorageService } from '../src/modules/storage/storage.service';
import { ConfigService } from '@nestjs/config';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** A mail server that accepts connections and refuses every recipient, quoting the address. */
function refusingMailServer(): Promise<Server> {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
        const to = /^RCPT TO:(<[^>]+>)/i.exec(line);
        if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/i.test(line)) socket.write('235 ok\r\n');
        else if (to) socket.write(`550 5.1.1 ${to[1]}: user unknown\r\n`);
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

describe('when a service the API depends on is down', () => {
  let ctx: TestContext;
  let w: World;
  let closedPort: number;
  let mailPort: number;
  let refusing: Server;

  /** The real mail service, configured for `port`, in place of the test inbox. */
  const useMailServer = (port: () => number) => {
    const settings: Record<string, string> = {
      NODE_ENV: 'production', MAIL_DRIVER: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port()),
      SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'no-reply@example.com',
    };
    const real = new MailService({ get: (k: string, d?: string) => settings[k] ?? d } as unknown as ConfigService);
    const used = ctx.app.get(MailService) as any;
    for (const k of ['config', 'transporter', 'outageUntil']) used[k] = (real as any)[k];
    used.send = MailService.prototype.send;
    return used as MailService;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    refusing = await refusingMailServer();
    mailPort = (refusing.address() as AddressInfo).port;
    const once = createServer();
    await new Promise<void>((resolve) => once.listen(0, '127.0.0.1', resolve));
    closedPort = (once.address() as AddressInfo).port;
    await new Promise((resolve) => once.close(resolve));
  });
  afterAll(async () => {
    refusing?.close();
    await ctx?.close();
  });

  describe('email', () => {
    const signUp = (email: string) =>
      ctx.http().post(api('/auth/register')).send({ email, password: 'Str0ng!Passw0rd', firstName: 'A', lastName: 'B', acceptTerms: true });

    it('sign-up still works, and password reset says the same for every address', async () => {
      const mail = useMailServer(() => closedPort);
      const email = `outage.${uniq()}@x.test`;
      expect((await signUp(email)).status).toBe(201);
      await vi.waitFor(() => expect(mail.canDeliver).toBe(false));
      for (const address of [email, `nobody.${uniq()}@x.test`]) {
        const res = await ctx.http().post(api('/auth/forgot-password')).send({ email: address });
        expect(res.status).toBe(503);
      }
    });

    it('a new verification email that could not be sent can be asked for again at once', async () => {
      const mail = useMailServer(() => closedPort) as any;
      const user = await ctx.prisma.user.findUniqueOrThrow({ where: { id: w.opA.id } });
      await ctx.prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: null } });
      for (let i = 0; i < 2; i++) {
        mail.outageUntil = 0;
        const res = await ctx.http().post(api('/auth/verify-email/request')).set(bearer(w.opA));
        expect(res.status).toBe(503);
      }
      await ctx.prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: user.emailVerifiedAt } });
    });

    it('one refused address does not stop email for everyone, and is not repeated in the error', async () => {
      const mail = useMailServer(() => mailPort);
      const error: Error = await mail.send({ to: 'aisha@example.com', subject: 's', text: 't' }).then(
        () => expect.unreachable(),
        (e) => e,
      );
      expect(error.message).toBe('email not delivered (EENVELOPE 550)');
      expect(mail.canDeliver).toBe(true);
    });

    it('waiting email is sent once the mail server is back', async () => {
      const mail = useMailServer(() => closedPort);
      mail.onModuleDestroy(); // drops what the tests above left waiting
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const sent: string[] = [];
        let down = true;
        mail.send = async (m) => {
          if (down) throw new MailNotDeliveredError('ESOCKET', false);
          sent.push(m.subject);
          return { delivered: true, driver: 'smtp' };
        };
        mail.sendInBackground({ to: 'a@x.test', subject: 'hello', text: 't' });
        await vi.advanceTimersByTimeAsync(14_000);
        expect(sent).toEqual([]);
        down = false;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(sent).toEqual(['hello']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('file storage', () => {
    let before: ConfigService;
    beforeEach(() => {
      const storage = ctx.app.get(StorageService) as any;
      before ??= storage.config;
      const settings: Record<string, string> = {
        STORAGE_DRIVER: 's3', S3_REGION: 'us-east-1', S3_FORCE_PATH_STYLE: 'true', S3_ENDPOINT: `http://127.0.0.1:${closedPort}`,
        S3_BUCKET: 'private', S3_PUBLIC_BUCKET: 'public', S3_PUBLIC_BASE_URL: 'https://media.example.com',
        S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b',
      };
      storage.config = { get: (k: string) => settings[k] };
      storage.s3 = undefined;
    });
    afterAll(() => {
      const storage = ctx.app.get(StorageService) as any;
      storage.config = before;
      storage.s3 = undefined;
    });

    it('an upload is refused with "try again" and leaves no record', async () => {
      const count = () => ctx.prisma.mediaObject.count({ where: { ownerUserId: w.opA.id } });
      const had = await count();
      const res = await ctx.http().post(api('/uploads')).set(bearer(w.opA)).attach('file', PNG, 'a.png');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('STORAGE_UNAVAILABLE');
      expect(await count()).toBe(had);
    });
  });

  it('Stripe: a payment is refused with "try again", nothing is recorded, and the next one does not wait', async () => {
    const payments = ctx.app.get(PaymentsService) as any;
    const provider = new StripeProvider({ secretKey: 'sk_test_x', webhookSecret: 'whsec_x', publishableKey: 'pk_test_x' });
    (provider as any).client = new Stripe('sk_test_x', { host: '127.0.0.1', port: closedPort, protocol: 'http', maxNetworkRetries: 0 });
    const usual = payments.providers.get('stripe');
    payments.providers.set('stripe', provider);
    const name = vi.spyOn(payments, 'defaultProviderName', 'get').mockReturnValue('stripe');
    const calls = vi.spyOn(provider, 'createIntent');
    try {
      const created = await ctx.http().post(api('/finance/invoices')).set(bearer(w.opA)).send({ issuedToName: 'Outage', subtotal: 100 });
      const invoiceId = (created.body.data ?? created.body).id;
      await ctx.http().put(api(`/finance/invoices/${invoiceId}/issue`)).set(bearer(w.opA));
      for (let i = 0; i < 2; i++) {
        const res = await ctx.http().post(api('/payments/intents')).set(bearer(w.opA)).send({ invoiceId, amount: 100, idempotencyKey: `outage-${uniq()}` });
        expect(res.status).toBe(503);
      }
      expect(calls).toHaveBeenCalledTimes(1);
      expect(await ctx.prisma.payment.count({ where: { invoiceId } })).toBe(0);
    } finally {
      name.mockRestore();
      payments.providers.set('stripe', usual);
      payments.providerOutageUntil = 0;
    }
  });
});
