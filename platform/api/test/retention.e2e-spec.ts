import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext, tokenFromMail } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';
import { AuditService } from '../src/modules/audit/audit.service';
import { TravelerErasureService } from '../src/modules/pilgrims/traveler-erasure.service';
import { AuditDetailsService } from '../src/modules/retention/audit-details.service';
import { RetentionCleanupService } from '../src/modules/retention/retention-cleanup.service';
import type { RetentionOptions, RetentionReport } from '../src/modules/retention/retention-report';
import { REMOVE_POSTS_SETTING, RETENTION_PERIODS } from '../src/modules/retention/retention-settings';
import { CleanupRefusedError } from '../src/modules/storage/cleanup/orphan-cleanup.service';
import { StorageService } from '../src/modules/storage/storage.service';
import { PrismaService } from '../src/prisma/prisma.service';

/** The clean-up of kept personal data: off by default, reports first, and never touches what must stay. */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(256)]);
const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const PASSWORD = 'Delete-Me-2026';
/** Every rule on, with a different period for each so a mix-up shows. */
const ALL_ON: Record<string, string> = Object.fromEntries(Object.values(RETENTION_PERIODS).map((name, i) => [name, String(100 + i * 10)]));

describe('retention', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
  });
  afterAll(async () => ctx?.close());

  const settings = (env: Record<string, string>) => ({ get: (key: string) => env[key] }) as unknown as ConfigService;
  const storage = () => ctx.app.get(StorageService);
  /** The job as it runs on a server: with the API's restricted database login. */
  const cleanup = (env: Record<string, string>, opts: RetentionOptions = {}) =>
    new RetentionCleanupService(
      ctx.app.get(PrismaService), storage(), ctx.app.get(TravelerErasureService, { strict: false }), ctx.app.get(AuditService, { strict: false }), settings(env),
    ).run(opts);
  const ids = (report: RetentionReport, rule: string, what: 'due' | 'deleted' | 'kept' | 'failed') =>
    report.rules.find((r) => r.rule === rule)![what].map((i) => i.id);
  const keptFor = (report: RetentionReport, rule: string, id: string) => report.rules.find((r) => r.rule === rule)!.kept.find((i) => i.id === id)?.reason;

  type Method = 'get' | 'patch' | 'put' | 'post' | 'delete';
  async function ok(who: { token: string }, method: Method, path: string, body?: object) {
    const req = ctx.http()[method](api(path)).set(bearer(who as Actor));
    const res = await (body ? req.send(body) : req);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body.data;
  }
  async function person() {
    const email = `keep.${uniq()}@people.test`;
    ctx.mails.length = 0;
    expect((await ctx.http().post(api('/auth/register')).send({ email, password: PASSWORD, firstName: 'Rana', lastName: 'Leaving', acceptTerms: true })).status).toBe(201);
    await ctx.http().post(api('/auth/verify-email/confirm')).send({ token: tokenFromMail(ctx.mails.find((m) => m.to === email)!.text) });
    const token = (await ctx.http().post(api('/auth/login')).send({ email, password: PASSWORD })).body.data.accessToken as string;
    const { id } = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
    await ok({ token }, 'get', '/social/accounts/me');
    return { id, token };
  }
  const leave = async (who: { token: string }) =>
    expect((await ctx.http().delete(api('/auth/me')).set(bearer(who as Actor)).send({ password: PASSWORD })).status).toBe(204);
  const deletedOn = (id: string, date: Date) => ctx.prisma.user.update({ where: { id }, data: { deletedAt: date } });
  const report = (targetType: string, targetId: string, targetUserId: string, extra: Partial<Prisma.ContentReportUncheckedCreateInput> = {}) =>
    ctx.prisma.contentReport.create({ data: { reporterUserId: w.travelerB.id, targetType, targetId, targetUserId, reason: 'abuse', ...extra } });
  const settle = (id: string, resolvedAt = new Date()) =>
    ctx.prisma.contentReport.update({ where: { id }, data: { status: 'dismissed', openKey: null, resolvedAt } });

  /** Number and content of the rows of every table in these schemas (all when empty). */
  async function contents(schemas: string[] = [], except: string[] = []) {
    const tables = await ctx.prisma.$queryRaw<{ s: string; t: string }[]>`
      SELECT table_schema AS s, table_name AS t FROM information_schema.tables
       WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema', 'public') ORDER BY 1, 2`;
    const out: Record<string, string> = {};
    for (const { s, t } of tables) {
      if ((schemas.length && !schemas.includes(s)) || except.includes(t)) continue;
      const table = Prisma.raw(`"${s}"."${t}"`);
      const [row] = await ctx.prisma.$queryRaw<{ h: string }[]>`SELECT count(*) || ':' || coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS h FROM ${table} x`;
      out[`${s}.${t}`] = row.h;
    }
    return out;
  }

  it('without settings it looks nothing up and changes nothing, even when told to delete', async () => {
    const before = await contents();
    const result = await cleanup({}, { apply: true });
    expect(result.rules).toEqual([]);
    expect(result.off).toHaveLength(9);
    expect(await contents()).toEqual(before);
  });

  it('refuses production without the flag, and refuses a setting it cannot read', async () => {
    await expect(cleanup({ ...ALL_ON, NODE_ENV: 'production' }, { apply: true })).rejects.toBeInstanceOf(CleanupRefusedError);
    await expect(cleanup({ ...ALL_ON, RETENTION_VISA_FILES_DAYS: '1' }, { apply: true })).rejects.toThrow(/Nothing was deleted.*RETENTION_VISA_FILES_DAYS/);
    await expect(cleanup(ALL_ON, { maxDeletions: 0 })).rejects.toBeInstanceOf(CleanupRefusedError);
  });

  describe('posts and comments of a deleted account', () => {
    /** Writes in the community and in a trip group, with answers by other people. */
    async function writer() {
      const me = await person();
      const post = await ok(me, 'post', '/social/posts', { type: 'UPDATE', content: `Mine ${uniq()}` });
      const second = await ok(me, 'post', '/social/posts', { type: 'UPDATE', content: `Mine too ${uniq()}` });
      const answer = await ok(w.travelerB, 'post', `/social/posts/${post.id}/comments`, { content: 'An answer' });
      const other = await ok(w.travelerB, 'post', '/social/posts', { type: 'UPDATE', content: `Someone else's ${uniq()}` });
      const comment = await ok(me, 'post', `/social/posts/${other.id}/comments`, { content: 'My comment' });
      const reply = await ok(w.travelerB, 'post', `/social/posts/${other.id}/comments`, { content: 'A reply to it', parentId: comment.id });
      const unrelated = await ok(w.travelerB, 'post', `/social/posts/${other.id}/comments`, { content: 'Unrelated' });
      const group = await ctx.prisma.tripGroup.create({ data: { tenantId: w.tenants.opA, name: `Trip ${uniq()}`, capacity: 5 } });
      const groupPost = await ctx.prisma.groupPost.create({ data: { groupId: group.id, authorId: me.id, body: 'In the group' } });
      const theirs = await ctx.prisma.groupPost.create({ data: { groupId: group.id, authorId: w.opA.id, body: 'From the operator' } });
      const groupComment = await ctx.prisma.groupPostComment.create({ data: { postId: theirs.id, authorId: me.id, body: 'Thanks' } });
      const poll = await ctx.prisma.groupPoll.create({ data: { groupId: group.id, authorId: me.id, question: 'When?' } });
      return { me, post, second, answer, other, comment, reply, unrelated, groupPost, theirs, groupComment, poll };
    }
    type Written = Awaited<ReturnType<typeof writer>>;
    const stored = async (x: Written) => ({
      post: await ctx.prisma.post.count({ where: { id: x.post.id } }),
      second: await ctx.prisma.post.count({ where: { id: x.second.id } }),
      answer: await ctx.prisma.comment.count({ where: { id: x.answer.id } }),
      comment: await ctx.prisma.comment.count({ where: { id: x.comment.id } }),
      reply: await ctx.prisma.comment.count({ where: { id: x.reply.id } }),
      groupPost: await ctx.prisma.groupPost.count({ where: { id: x.groupPost.id } }),
      groupComment: await ctx.prisma.groupPostComment.count({ where: { id: x.groupComment.id } }),
      poll: await ctx.prisma.groupPoll.count({ where: { id: x.poll.id } }),
    });
    const all = (n: number) => ({ post: n, second: n, answer: n, comment: n, reply: n, groupPost: n, groupComment: n, poll: n });
    async function leaveWithPosts(who: { token: string }) {
      process.env[REMOVE_POSTS_SETTING] = 'true';
      try {
        await leave(who);
      } finally {
        delete process.env[REMOVE_POSTS_SETTING];
      }
    }
    const ON = { [REMOVE_POSTS_SETTING]: 'true' };

    it('stay, unnamed and visible, while the option is off', async () => {
      const x = await writer();
      await leave(x.me);
      expect(await stored(x)).toEqual(all(1));
      expect((await ok(w.travelerB, 'get', `/social/posts/${x.other.id}/comments`)).items.map((c: { id: string }) => c.id)).toContain(x.comment.id);
    });

    it('go with the account when it is on; what other people wrote elsewhere stays and is counted right', async () => {
      const x = await writer();
      expect((await ctx.prisma.post.findUniqueOrThrow({ where: { id: x.other.id } })).commentCount).toBe(3);
      await leaveWithPosts(x.me);
      expect(await stored(x)).toEqual(all(0));
      expect((await ctx.prisma.post.findUniqueOrThrow({ where: { id: x.other.id } })).commentCount).toBe(1);
      const left = await ok(w.travelerB, 'get', `/social/posts/${x.other.id}/comments`);
      expect(left.items.map((c: { id: string }) => c.id)).toEqual([x.unrelated.id]);
      expect(await ctx.prisma.groupPost.count({ where: { id: x.theirs.id } })).toBe(1);
      expect(await ctx.prisma.notification.count({ where: { actorId: x.me.id, type: { in: ['POST_COMMENT', 'COMMENT_REPLY'] } } })).toBe(0);
      const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resource: 'user', resourceId: x.me.id, action: 'SOFT_DELETE' } });
      expect(row.metadata).toMatchObject({ writtenContentRemoved: { posts: 2, groupPosts: 1, groupComments: 1, polls: 1 }, writtenContentHeldForReports: 0 });
    });

    it('a post and a thread with an open report leave view at once and are deleted once it is decided', async () => {
      const x = await writer();
      const onPost = await report('post', x.post.id, x.me.id);
      // Somebody else's reply is reported: the comment it answers is part of what the moderator reads.
      const onReply = await report('comment', x.reply.id, w.travelerB.id);
      await leaveWithPosts(x.me);
      expect(await stored(x)).toEqual({ ...all(0), post: 1, answer: 1, comment: 1, reply: 1 });
      expect((await ctx.http().get(api(`/social/posts/${x.post.id}`)).set(bearer(w.travelerB))).status).toBe(404);
      expect((await ok(w.travelerB, 'get', `/social/posts/${x.other.id}/comments`)).items.map((c: { id: string }) => c.id)).toEqual([x.unrelated.id]);
      const queue = await ok(w.superAdmin, 'get', '/social/reports?status=open&limit=100');
      expect(queue.items.find((r: { id: string }) => r.id === onPost.id).target).toMatchObject({ hidden: true, excerpt: x.post.body ?? expect.stringContaining('Mine') });

      const waiting = await cleanup(ON, { apply: true });
      expect(keptFor(waiting, 'deletedAccountPosts', x.me.id)).toBe('open-report');
      expect((await stored(x)).post).toBe(1);

      await settle(onPost.id);
      await settle(onReply.id);
      expect(ids(await cleanup(ON), 'deletedAccountPosts', 'due')).toContain(x.me.id);
      expect((await stored(x)).post).toBe(1);
      expect(ids(await cleanup(ON, { apply: true }), 'deletedAccountPosts', 'deleted')).toContain(x.me.id);
      expect(await stored(x)).toEqual(all(0));
    });

    it('an open report about the person keeps everything, out of view', async () => {
      const x = await writer();
      const open = await report('user', x.me.id, x.me.id);
      await leaveWithPosts(x.me);
      expect(await stored(x)).toEqual(all(1));
      expect(await ctx.prisma.post.count({ where: { id: { in: [x.post.id, x.second.id] }, deletedAt: null } })).toBe(0);
      expect((await ctx.prisma.groupPost.findUniqueOrThrow({ where: { id: x.groupPost.id } })).hiddenAt).not.toBeNull();
      await settle(open.id);
      await cleanup(ON, { apply: true });
      expect(await stored(x)).toEqual(all(0));
    });
  });

  it('messages of a deleted account go after the period; the other person\'s own messages and reported ones stay', async () => {
    const [me, recent, reported] = [await person(), await person(), await person()];
    const chat = async (who: { token: string }) => {
      const c = await ok(who, 'post', '/social/conversations/open', { recipientUserId: w.travelerB.id });
      const sent = await ok(who, 'post', `/social/conversations/${c.id}/messages`, { body: `Private ${uniq()}` });
      const second = await ok(who, 'post', `/social/conversations/${c.id}/messages`, { body: `Second ${uniq()}` });
      const back = await ok(w.travelerB, 'post', `/social/conversations/${c.id}/messages`, { body: 'My own words' });
      return { sent: sent.id as string, second: second.id as string, back: back.id as string };
    };
    const [a, b, c] = [await chat(me), await chat(recent), await chat(reported)];
    const open = await report('message', c.sent, reported.id);
    for (const who of [me, recent, reported]) await leave(who);
    await deletedOn(me.id, ago(101));
    await deletedOn(recent.id, ago(99));
    await deletedOn(reported.id, ago(101));
    const left = async (list: string[]) => (await ctx.prisma.message.findMany({ where: { id: { in: list } } })).map((m) => m.id).sort();

    const env = { [RETENTION_PERIODS.deletedAccountMessages]: '100' };
    const planned = await cleanup(env);
    expect(ids(planned, 'deletedAccountMessages', 'due').sort()).toEqual([me.id, reported.id].sort());
    expect(await left([a.sent, a.second])).toHaveLength(2);

    await cleanup(env, { apply: true });
    expect(await left(Object.values(a))).toEqual([a.back]);
    expect(await left(Object.values(b))).toHaveLength(3);
    expect(await left(Object.values(c))).toEqual([c.sent, c.back].sort());
    expect(await ctx.prisma.notification.count({ where: { actorId: me.id, type: 'MESSAGE' } })).toBe(0);
    expect(keptFor(await cleanup(env, { apply: true }), 'deletedAccountMessages', reported.id)).toBe('open-report');
    await settle(open.id);
    await cleanup(env, { apply: true });
    expect(await left(Object.values(c))).toEqual([c.back]);
  });

  /** A traveler with a finished booking, an invoice and a payment. */
  async function traveler(tenantId: string, extra: { status?: 'COMPLETED' | 'CONFIRMED'; returned?: Date } = {}) {
    const mark = uniq();
    const p = await ctx.prisma.pilgrim.create({ data: { tenantId, firstNameEn: 'Tariq', lastNameEn: mark, passportNumber: `P${mark}` } });
    const booking = await ctx.prisma.booking.create({
      data: {
        tenantId, bookingRef: `R-${mark}`, status: extra.status ?? 'COMPLETED', totalAmountCents: 100n, returnDate: extra.returned,
        pilgrims: { create: { tenantId, pilgrimId: p.id } },
      },
    });
    const invoice = await ctx.prisma.invoice.create({
      data: { tenantId, invoiceRef: `I-${mark}`, status: 'PAID', bookingId: booking.id, pilgrimId: p.id, issuedToName: `Tariq ${mark}`, subtotalCents: 100n, totalCents: 100n },
    });
    await ctx.prisma.payment.create({
      data: { tenantId, invoiceId: invoice.id, bookingId: booking.id, pilgrimId: p.id, status: 'COMPLETED', amountCents: 100n, currency: 'SAR', gateway: 'cash', idempotencyKey: mark },
    });
    return { id: p.id, bookingId: booking.id, mark };
  }
  const nameOf = async (id: string) => (await ctx.prisma.pilgrim.findUniqueOrThrow({ where: { id } })).firstNameEn;

  it('archived traveler records are erased after the period, unless they are recent, active or have open work', async () => {
    const [old, recent, active, busy] = [
      await traveler(w.tenants.opA), await traveler(w.tenants.opA), await traveler(w.tenants.opA), await traveler(w.tenants.opA, { status: 'CONFIRMED' }),
    ];
    const archive = (id: string, date: Date) => ctx.prisma.pilgrim.update({ where: { id }, data: { deletedAt: date } });
    await archive(old.id, ago(101));
    await archive(recent.id, ago(99));
    await archive(busy.id, ago(500));
    const money = await contents(['plugin_finance']);

    const env = { [RETENTION_PERIODS.archivedTravelers]: '100' };
    const planned = await cleanup(env);
    expect(ids(planned, 'archivedTravelers', 'due')).toEqual([old.id]);
    expect(keptFor(planned, 'archivedTravelers', busy.id)).toBe('open-work');
    expect(await nameOf(old.id)).toBe('Tariq');

    const done = await cleanup(env, { apply: true });
    expect(ids(done, 'archivedTravelers', 'deleted')).toEqual([old.id]);
    expect(JSON.stringify(done)).not.toContain(old.mark);
    expect([await nameOf(old.id), await nameOf(recent.id), await nameOf(active.id), await nameOf(busy.id)]).toEqual(['Deleted', 'Tariq', 'Tariq', 'Tariq']);
    expect(await contents(['plugin_finance'])).toEqual(money);
    expect(await ctx.prisma.booking.count({ where: { id: old.bookingId } })).toBe(1);
    const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { resource: 'pilgrim', resourceId: old.id, action: 'DELETE' } });
    expect(row).toMatchObject({ actorEmail: 'system:retention-cleanup', actorId: null, tenantId: w.tenants.opA });
  });

  const put = (prefix: string) => storage().put({ buffer: PDF, originalName: 'x.pdf', prefix });
  const fileExists = async (key: string) => {
    for await (const o of storage().listObjects()) if (o.storageKey === key) return true;
    return false;
  };
  async function visaCase(tenantId: string, data: Partial<Prisma.VisaApplicationUncheckedCreateInput>) {
    const c = await ctx.prisma.visaApplication.create({ data: { tenantId, regulatorySystem: 'MANUAL', applicantName: 'Vera Visa', ...data } });
    const file = await put(`visa-documents/${c.id}`);
    await ctx.prisma.visaDocument.create({
      data: {
        tenantId, applicationId: c.id, name: 'Passport', status: 'RECEIVED', version: 1,
        versions: { create: { version: 1, url: file.storageKey, storageKey: file.storageKey, driver: storage().driver } },
      },
    });
    return { id: c.id, key: file.storageKey };
  }
  const backdate = (id: string, date: Date) => ctx.prisma.$executeRaw`UPDATE plugin_visa.visa_applications SET updated_at = ${date} WHERE id = ${id}::uuid`;

  it('files of finished visa cases go after the trip or the refusal; the case and its result stay', async () => {
    const t = w.tenants.visaA;
    const back = async (days: number, status?: 'CONFIRMED') => (await traveler(t, { returned: ago(days), status })).bookingId;
    const due = {
      trip: await visaCase(t, { status: 'APPROVED', bookingId: await back(102), expiresAt: ago(-200) }),
      refused: await visaCase(t, { status: 'REJECTED', rejectedAt: ago(102) }),
      expired: await visaCase(t, { status: 'EXPIRED', expiresAt: ago(102) }),
    };
    const stay = {
      tripRecent: await visaCase(t, { status: 'APPROVED', bookingId: await back(98), expiresAt: ago(300) }),
      refusedRecent: await visaCase(t, { status: 'REJECTED', rejectedAt: ago(98) }),
      open: await visaCase(t, { status: 'UNDER_REVIEW', submittedAt: ago(500) }),
      openBooking: await visaCase(t, { status: 'APPROVED', bookingId: await back(500, 'CONFIRMED') }),
      openRequest: await visaCase(t, { status: 'REJECTED', rejectedAt: ago(500) }),
      noDate: await visaCase(t, { status: 'APPROVED' }),
    };
    await ctx.prisma.visaServiceRequest.create({ data: { tenantId: t, ticketNumber: `T-${uniq()}`, subject: 'Appeal', visaApplicationId: stay.openRequest.id } });
    for (const c of Object.values({ ...due, ...stay })) await backdate(c.id, ago(500));

    const env = { [RETENTION_PERIODS.visaFiles]: '100' };
    const planned = await cleanup(env);
    const dueIds = Object.values(due).map((c) => c.id).sort();
    expect(ids(planned, 'visaFiles', 'due').sort()).toEqual(dueIds);
    expect([stay.openBooking, stay.openRequest, stay.noDate].map((c) => keptFor(planned, 'visaFiles', c.id))).toEqual(['open-work', 'open-work', 'no-end-date']);
    for (const c of Object.values(due)) expect(await fileExists(c.key)).toBe(true);

    // A file that cannot be deleted keeps the list, and the next run tries again.
    const real = storage().removePrivateFolder;
    storage().removePrivateFolder = async () => ({ removed: 0, failed: 1 });
    try {
      expect(ids(await cleanup(env, { apply: true }), 'visaFiles', 'failed').sort()).toEqual(dueIds);
    } finally {
      storage().removePrivateFolder = real;
    }
    expect(await ctx.prisma.visaDocument.count({ where: { applicationId: { in: dueIds } } })).toBe(3);

    expect(ids(await cleanup(env, { apply: true }), 'visaFiles', 'deleted').sort()).toEqual(dueIds);
    for (const c of Object.values(due)) expect(await fileExists(c.key)).toBe(false);
    for (const c of Object.values(stay)) expect(await fileExists(c.key)).toBe(true);
    expect(await ctx.prisma.visaDocument.count({ where: { applicationId: { in: dueIds } } })).toBe(0);
    expect(await ctx.prisma.visaApplication.findUniqueOrThrow({ where: { id: due.refused.id } })).toMatchObject({ status: 'REJECTED', applicantName: 'Vera Visa' });
    expect(ids(await cleanup(env, { apply: true }), 'visaFiles', 'due')).toEqual([]);
  });

  it('verification documents: rejected and replaced ones, and those of archived organizations, go; the rest stays', async () => {
    const org = (deletedAt?: Date) => ctx.prisma.tenant.create({
      data: { slug: `kyc-${uniq()}`, name: 'Kyc', type: 'OPERATOR', status: deletedAt ? 'CHURNED' : 'ACTIVE', email: 'kyc@example.test', country: 'SA', deletedAt },
    });
    const [live, closed, closedRecently] = [await org(), await org(ago(101)), await org(ago(99))];
    const record = async (tenantId: string, data: Partial<Prisma.TenantKycUncheckedCreateInput>, files?: { storageKey: string }[], updated = ago(300)) => {
      const documents = files ?? [await put(`kyc/${tenantId}`)];
      const r = await ctx.prisma.tenantKyc.create({
        data: { tenantId, registrySource: 'MANUAL', ...data, documents: documents.map((f) => ({ storageKey: f.storageKey, driver: storage().driver, name: 'Licence' })) },
      });
      await ctx.prisma.$executeRaw`UPDATE core.tenant_kyc SET updated_at = ${updated} WHERE id = ${r.id}::uuid`;
      return { id: r.id, files: documents };
    };
    const shared = await put(`kyc/${live.id}`);
    const rejected = await record(live.id, { rejectionReason: 'Unreadable' }, [await put(`kyc/${live.id}`), shared]);
    const rejectedRecently = await record(live.id, { rejectionReason: 'Unreadable' }, undefined, ago(99));
    const replaced = await record(live.id, { verifiedAt: ago(400) });
    const current = await record(live.id, { verifiedAt: ago(200) }, [shared]);
    const change = await record(live.id, { verifiedAt: ago(150), requestedChanges: { name: { from: 'A', to: 'B' } } });
    const undecided = await record(live.id, {});
    const ofClosed = await record(closed.id, { verifiedAt: ago(900) });
    const ofRecent = await record(closedRecently.id, { verifiedAt: ago(900) });

    const env = { [RETENTION_PERIODS.rejectedKyc]: '100', [RETENTION_PERIODS.approvedKyc]: '100' };
    const planned = await cleanup(env);
    expect(ids(planned, 'rejectedKyc', 'due').sort()).toEqual([rejected.id, replaced.id].sort());
    expect(ids(planned, 'approvedKyc', 'due')).toEqual([ofClosed.id]);
    expect(await fileExists(replaced.files[0].storageKey)).toBe(true);

    await cleanup(env, { apply: true });
    for (const r of [rejected, replaced, ofClosed]) {
      expect((await ctx.prisma.tenantKyc.findUniqueOrThrow({ where: { id: r.id } })).documents).toEqual([]);
      expect(await fileExists(r.files[0].storageKey)).toBe(false);
    }
    for (const r of [rejectedRecently, current, change, undecided, ofRecent]) expect(await fileExists(r.files[0].storageKey)).toBe(true);
    await ctx.prisma.tenantKyc.deleteMany({ where: { tenantId: { in: [live.id, closed.id, closedRecently.id] } } });
  });

  it('closed reports and contact messages go after the period; open ones and a suspension in force stay, however old', async () => {
    const subject = w.travelerA.id;
    const closed = { status: 'actioned', openKey: null };
    const due = await report('post', randomUUID(), subject, { ...closed, resolvedAt: ago(101) });
    const stay = [
      await report('post', randomUUID(), subject, { ...closed, resolvedAt: ago(99) }),
      await report('post', randomUUID(), subject, { createdAt: ago(900) }),
      await report('user', randomUUID(), subject, { ...closed, resolvedAt: ago(900), targetHidden: true }),
    ];
    const message = async (status: 'NEW' | 'IN_REVIEW' | 'RESOLVED' | 'ARCHIVED', date: Date) => {
      const m = await ctx.prisma.publicInquiry.create({ data: { type: 'CONTACT', status, email: 'asks@people.test', createdAt: date } });
      await ctx.prisma.$executeRaw`UPDATE core.public_inquiries SET updated_at = ${date} WHERE id = ${m.id}::uuid`;
      return m.id;
    };
    const dueMessages = [await message('RESOLVED', ago(101)), await message('ARCHIVED', ago(101))];
    const stayMessages = [await message('RESOLVED', ago(99)), await message('NEW', ago(900)), await message('IN_REVIEW', ago(900))];

    const env = { [RETENTION_PERIODS.closedReports]: '100', [RETENTION_PERIODS.closedInquiries]: '100' };
    const planned = await cleanup(env);
    expect(ids(planned, 'closedReports', 'due')).toEqual([due.id]);
    expect(ids(planned, 'closedInquiries', 'due').sort()).toEqual([...dueMessages].sort());
    // One record per run: the rest waits for the next.
    const first = await cleanup(env, { apply: true, maxDeletions: 1 });
    expect(first.rules.map((r) => [r.deleted.length, r.truncated])).toEqual([[1, false], [0, true]]);
    await cleanup(env, { apply: true });
    expect(await ctx.prisma.contentReport.count({ where: { id: due.id } })).toBe(0);
    expect(await ctx.prisma.contentReport.count({ where: { id: { in: stay.map((r) => r.id) } } })).toBe(3);
    expect(await ctx.prisma.publicInquiry.count({ where: { id: { in: dueMessages } } })).toBe(0);
    expect(await ctx.prisma.publicInquiry.count({ where: { id: { in: stayMessages } } })).toBe(3);
    await ctx.prisma.contentReport.deleteMany({ where: { id: { in: stay.map((r) => r.id) } } });
  });

  it('travelers of an organization nobody is left in go after the period; its money records and open work stay', async () => {
    const org = async (members: Partial<Prisma.UserUncheckedCreateInput>[]) => {
      const t = await ctx.prisma.tenant.create({ data: { slug: `gone-${uniq()}`, name: 'Gone', type: 'OPERATOR', status: 'ACTIVE', email: 'gone@example.test', country: 'SA' } });
      for (const m of members) await ctx.prisma.user.create({ data: { tenantId: t.id, firstName: 'M', lastName: 'M', status: 'INACTIVE', ...m } });
      return t.id;
    };
    const gone = await org([{ deletedAt: ago(800) }, { deletedAt: ago(101) }]);
    const goneRecently = await org([{ deletedAt: ago(800) }, { deletedAt: ago(99) }]);
    const inUse = await org([{ deletedAt: ago(800) }, { status: 'ACTIVE' }]);
    const never = await org([]);
    const people = { gone: await traveler(gone), busy: await traveler(gone, { status: 'CONFIRMED' }), recent: await traveler(goneRecently), inUse: await traveler(inUse), never: await traveler(never) };
    const done = await visaCase(gone, { status: 'REJECTED', applicantPassport: 'X123' });
    const open = await visaCase(gone, { status: 'SUBMITTED' });
    const ticket = await ctx.prisma.visaServiceRequest.create({ data: { tenantId: gone, ticketNumber: `T-${uniq()}`, subject: 'Question', requesterName: 'Vera', status: 'CLOSED' } });
    const money = await contents(['plugin_finance']);

    const env = { [RETENTION_PERIODS.closedOrganizationTravelers]: '100' };
    const rule = 'closedOrganizationTravelers';
    const planned = await cleanup(env);
    expect(ids(planned, rule, 'due').sort()).toEqual([people.gone.id, done.id, ticket.id].sort());
    expect(ids(planned, rule, 'kept').sort()).toEqual([people.busy.id, open.id].sort());

    expect(ids(await cleanup(env, { apply: true }), rule, 'failed')).toEqual([]);
    expect([await nameOf(people.gone.id), await nameOf(people.busy.id), await nameOf(people.recent.id), await nameOf(people.inUse.id), await nameOf(people.never.id)])
      .toEqual(['Deleted', 'Tariq', 'Tariq', 'Tariq', 'Tariq']);
    expect(await ctx.prisma.visaApplication.findUniqueOrThrow({ where: { id: done.id } })).toMatchObject({ applicantName: 'Deleted traveler', applicantPassport: null, status: 'REJECTED' });
    expect([await fileExists(done.key), await fileExists(open.key)]).toEqual([false, true]);
    expect((await ctx.prisma.visaServiceRequest.findUniqueOrThrow({ where: { id: ticket.id } })).requesterName).toBeNull();
    expect(await contents(['plugin_finance'])).toEqual(money);
    expect(ids(await cleanup(env, { apply: true }), rule, 'due')).toEqual([]);
  });

  it('a report with every rule on changes nothing in the database', async () => {
    const p = await traveler(w.tenants.opA);
    await ctx.prisma.pilgrim.update({ where: { id: p.id }, data: { deletedAt: ago(1000) } });
    const before = await contents();
    const result = await cleanup({ ...ALL_ON, [REMOVE_POSTS_SETTING]: 'true' });
    expect(result.mode).toBe('report');
    expect(result.off).toEqual([]);
    expect(result.rules).toHaveLength(9);
    expect(ids(result, 'archivedTravelers', 'due')).toContain(p.id);
    expect(await contents()).toEqual(before);
  });

  it('with every rule on and a run that deletes, bookings, invoices and payments are the same as before', async () => {
    const before = await contents(['plugin_finance', 'plugin_hotel', 'plugin_transport', 'marketplace']);
    const bookings = await ctx.prisma.booking.findMany({ orderBy: { id: 'asc' } });
    await cleanup({ ...ALL_ON, [REMOVE_POSTS_SETTING]: 'true' }, { apply: true });
    expect(await contents(['plugin_finance', 'plugin_hotel', 'plugin_transport', 'marketplace'])).toEqual(before);
    expect(await ctx.prisma.booking.findMany({ orderBy: { id: 'asc' } })).toEqual(bookings);
  });

  describe('old audit rows', () => {
    const service = (prisma: unknown, env: Record<string, string>) =>
      new AuditDetailsService(prisma as PrismaService, ctx.app.get(AuditService, { strict: false }), settings(env));
    const row = (occurredAt: Date, actorEmail = `old.${uniq()}@people.test`) => ctx.prisma.auditLog.create({
      data: { action: 'LOGIN', namespace: 'core', resource: 'user', resourceId: 'r', actorId: w.opA.id, actorEmail, ipAddress: '203.0.113.7', userAgent: 'Phone', occurredAt },
    });
    const env = { [RETENTION_PERIODS.auditDetails]: '100' };

    it('lose the email, address and device, and keep who, what and when', async () => {
      const [old, recent, job] = [await row(ago(101)), await row(ago(99)), await row(ago(101), 'system:some-job')];
      const read = (id: string) => ctx.prisma.auditLog.findUniqueOrThrow({ where: { id } });

      expect(await service(ctx.prisma, {}).run({ apply: true })).toMatchObject({ days: null, due: 0, cleared: 0 });
      expect((await service(ctx.prisma, env).run()).due).toBeGreaterThanOrEqual(2);
      expect(await read(old.id)).toEqual(old);

      await service(ctx.prisma, env).run({ apply: true });
      expect(await read(old.id)).toEqual({ ...old, actorEmail: null, ipAddress: null, userAgent: null });
      expect(await read(job.id)).toMatchObject({ actorEmail: 'system:some-job', ipAddress: null });
      expect(await read(recent.id)).toEqual(recent);
      expect(await service(ctx.prisma, env).run()).toMatchObject({ due: 0 });
    });

    it('cannot be changed with the login the API uses', async () => {
      const old = await row(ago(101));
      await expect(service(ctx.appPrisma, env).run({ apply: true })).rejects.toThrow(/permission denied/);
      expect(await ctx.prisma.auditLog.findUniqueOrThrow({ where: { id: old.id } })).toEqual(old);
      await ctx.prisma.auditLog.update({ where: { id: old.id }, data: { ipAddress: null, userAgent: null, actorEmail: null } });
    });
  });
});
