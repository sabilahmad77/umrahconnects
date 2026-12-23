// Emails sent after the answer (verification at sign-up, password reset) wait in the database:
// a restart loses none, each goes out once, and one that cannot be sent is given up visibly.
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { MailMessage, MailNotDeliveredError, MailService } from '../src/modules/mail/mail.service';
import { WaitingMailService } from '../src/modules/mail/waiting-mail.service';
import { AuthService } from '../src/modules/auth/auth.service';

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

describe('waiting emails', () => {
  let ctx: TestContext;
  let mail: MailService;
  let sent: MailMessage[];
  let answer: () => Promise<void>;

  /** A second API process on the same database: same composers, its own sender. */
  const anotherProcess = () => {
    const other = new WaitingMailService(ctx.appPrisma, mail);
    const composers = (ctx.app.get(WaitingMailService) as any).composers;
    for (const [kind, compose] of composers) other.define(kind, compose);
    return other;
  };
  const signUp = async () => {
    const email = `wait.${uniq()}@x.test`;
    const res = await ctx.http().post(api('/auth/register')).send({ email, password: 'Str0ng!Passw0rd', firstName: 'A', lastName: 'B', acceptTerms: true });
    expect(res.status).toBe(201);
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
    return { email, id: user.id };
  };
  const row = (userId: string) => ctx.prisma.waitingEmail.findFirst({ where: { userId } });
  const due = (userId: string, data = {}) =>
    ctx.prisma.waitingEmail.updateMany({ where: { userId }, data: { nextAttemptAt: new Date(0), lockedUntil: null, ...data } });
  const to = (email: string) => sent.filter((m) => m.to === email);
  const down = async () => {
    throw new MailNotDeliveredError('ESOCKET', false);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    mail = ctx.app.get(MailService);
    mail.send = async (m) => {
      await answer();
      sent.push(m);
      return { delivered: true, driver: 'smtp' };
    };
  });
  beforeEach(async () => {
    sent = [];
    answer = async () => undefined;
    await ctx.prisma.waitingEmail.deleteMany();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => ctx?.close());

  it('an email that waits when the API stops is sent by the next one, with a link that works', async () => {
    answer = down;
    const { id, email } = await signUp();
    expect(await row(id)).toMatchObject({ kind: 'VERIFY_EMAIL', attempts: 1, failedAt: null, lastError: 'email not delivered (ESOCKET)' });

    answer = async () => undefined;
    await due(id);
    await anotherProcess().drain();
    expect(to(email)).toHaveLength(1);
    expect(await row(id)).toBeNull();
    const res = await ctx.http().post(api('/auth/verify-email/confirm')).send({ token: tokenFromMail(to(email)[0].text) });
    expect(res.status).toBeLessThan(300);
  });

  it('takes over from a process that died while sending, but not while it is still sending', async () => {
    const { id, email } = await signUp();
    sent = [];
    const cut = { userId: id, kind: 'VERIFY_EMAIL', attempts: 1 };
    await ctx.prisma.waitingEmail.create({ data: { ...cut, lockedUntil: new Date(Date.now() + 60_000) } });
    await anotherProcess().drain();
    expect(to(email)).toHaveLength(0);
    await due(id, { lockedUntil: new Date(Date.now() - 1) });
    await anotherProcess().drain();
    expect(to(email)).toHaveLength(1);
  });

  it('several processes at once send each email once', async () => {
    answer = down;
    const people = [];
    for (let i = 0; i < 12; i++) people.push(await signUp());
    answer = () => new Promise((resolve) => setTimeout(resolve, 20));
    await ctx.prisma.waitingEmail.updateMany({ data: { nextAttemptAt: new Date(0), lockedUntil: null } });
    await Promise.all([1, 2, 3].map(() => anotherProcess().drain()));
    expect(people.map((p) => to(p.email).length)).toEqual(people.map(() => 1));
    expect(await ctx.prisma.waitingEmail.count()).toBe(0);
  });

  it('a person waiting for an account email is not kept behind a long line of notices', async () => {
    const other = await signUp();
    await ctx.prisma.user.update({ where: { id: other.id }, data: { status: 'ACTIVE', emailVerifiedAt: new Date() } });
    sent = [];
    answer = down;
    const { id, email } = await signUp();
    await due(id, { nextAttemptAt: new Date(1000) });
    const notices = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      ctx.prisma.notification.create({ data: { recipientId: other.id, type: 'SYSTEM', title: `N${i}`, data: { email: 'booking-confirmed' } } })));
    await ctx.prisma.waitingEmail.createMany({ data: notices.map((n) => ({ userId: other.id, kind: 'NOTICE', reference: n.id, nextAttemptAt: new Date(0) })) });

    answer = () => new Promise((resolve) => setTimeout(resolve, 5));
    await anotherProcess().drain();
    expect(sent).toHaveLength(31);
    // Five are sent at a time, so it is in the first handful.
    expect(sent.findIndex((m) => m.to === email)).toBeLessThan(5);
  });

  it('gives up after the last try, says so in the log and keeps the record without the address', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    answer = down;
    const { id, email } = await signUp();
    for (let i = 0; i < 12; i++) {
      await due(id);
      await anotherProcess().drain();
    }
    const kept = await row(id);
    expect(kept).toMatchObject({ attempts: 8, lastError: 'email not delivered (ESOCKET)' });
    expect(kept!.failedAt).not.toBeNull();
    expect(JSON.stringify(kept)).not.toContain(email);
    expect(error.mock.calls.flat().join()).toContain('Gave up on an email (VERIFY_EMAIL) after 8 attempt(s)');
    // Nothing is lost for the person: they can ask again at once.
    answer = async () => undefined;
    await ctx.app.get(WaitingMailService).add('VERIFY_EMAIL', id);
    expect(to(email)).toHaveLength(1);
  });

  it('does not send a password reset that was asked for more than half an hour ago', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { id, email } = await signUp();
    sent = [];
    await ctx.prisma.waitingEmail.create({ data: { userId: id, kind: 'PASSWORD_RESET', requestedAt: new Date(Date.now() - 31 * 60_000) } });
    await anotherProcess().drain();
    expect(to(email)).toHaveLength(0);
    expect((await row(id))!.failedAt).not.toBeNull();
  });

  it('a refused address is not tried again', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    answer = async () => {
      throw new MailNotDeliveredError('EENVELOPE 550', true);
    };
    const { id } = await signUp();
    expect((await row(id))!.failedAt).not.toBeNull();
  });

  it('drops an email that is no longer wanted: address confirmed, or account deleted', async () => {
    const people = [await signUp(), await signUp()];
    sent = [];
    await ctx.prisma.user.update({ where: { id: people[0].id }, data: { emailVerifiedAt: new Date() } });
    await ctx.prisma.user.update({ where: { id: people[1].id }, data: { deletedAt: new Date() } });
    await ctx.prisma.waitingEmail.createMany({
      data: [
        { userId: people[0].id, kind: 'VERIFY_EMAIL' },
        { userId: people[1].id, kind: 'VERIFY_EMAIL' },
        { userId: people[1].id, kind: 'PASSWORD_RESET' },
      ],
    });
    await anotherProcess().drain();
    expect(sent).toEqual([]);
    expect(await ctx.prisma.waitingEmail.count()).toBe(0);
  });

  it('asking for the verification email by hand replaces the waiting one', async () => {
    answer = down;
    const { id, email } = await signUp();
    answer = async () => undefined;
    // The link of the failed try reached nobody, so the one-minute pause does not apply.
    await (ctx.app.get(AuthService) as AuthService).sendVerificationEmail(id);
    await due(id);
    await anotherProcess().drain();
    expect(to(email)).toHaveLength(1);
  });
});
