import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * Safety (Google Play User Generated Content policy), end to end over HTTP:
 * reports of posts, comments, messages, group discussions and users; user blocks; the platform
 * moderation queue; feed search; and the user ids clients need to block or
 * report. Every refusal is followed by a database read proving nothing changed.
 */

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

describe('social safety: reports, blocks, moderation queue and feed search', () => {
  let ctx: TestContext;
  let w: World;
  /** Staff of another organization who never used the community: no social account. */
  let outsiderId: string;
  const startedAt = new Date();

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await buildWorld(ctx);
    // Social accounts exist from the first social request.
    for (const a of [w.travelerA, w.travelerB, w.opA, w.hotelA, w.hotelB]) await ok(a, 'get', '/social/accounts/me');
    const outsider = await ctx.prisma.user.create({
      data: {
        tenantId: w.opB.tenantId, email: `outsider-${uniq()}@op-b.test`, passwordHash: 'x', firstName: 'Out', lastName: 'Sider',
        status: 'ACTIVE',
      },
    });
    outsiderId = outsider.id;
  });

  afterAll(async () => {
    if (ctx) {
      // Leave no block, suspension or direct message behind for the next spec file.
      const mine = { createdAt: { gte: startedAt } };
      await ctx.prisma.notification.deleteMany({ where: { ...mine, type: 'MESSAGE' } });
      await ctx.prisma.message.deleteMany({ where: mine });
      await ctx.prisma.conversation.deleteMany({ where: mine });
      const ids = [w.travelerA.id, w.travelerB.id, w.opA.id, w.hotelA.id];
      await ctx.prisma.userBlock.deleteMany({ where: { OR: [{ blockerUserId: { in: ids } }, { blockedUserId: { in: ids } }] } });
      await ctx.prisma.socialAccount.updateMany({ where: { userId: { in: ids } }, data: { isSuspended: false } });
      if (outsiderId) await ctx.prisma.user.delete({ where: { id: outsiderId } }).catch(() => undefined);
    }
    await ctx?.close();
  });

  const call = (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const req = ctx.http()[method](api(path)).set(bearer(a));
    return body !== undefined ? req.send(body) : req;
  };
  const ok = async (a: Actor, method: Method, path: string, body?: Record<string, unknown>) => {
    const res = await call(a, method, path, body);
    if (res.status >= 300) throw new Error(`${a.email} ${method.toUpperCase()} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    expect(res.body.success, `${method} ${path} envelope`).toBe(true);
    return res.body.data;
  };
  const post = (a: Actor, body: Record<string, unknown>) => ok(a, 'post', '/social/posts', { type: 'UPDATE', ...body });
  const feedIds = async (a: Actor, q = '') => ((await ok(a, 'get', `/social/feed?limit=100${q}`)).items as any[]).map((p) => p.id);
  const report = (a: Actor, body: Record<string, unknown>) => call(a, 'post', '/social/reports', body);
  const reportsBy = (a: Actor, targetId: string) => ctx.prisma.contentReport.findMany({ where: { reporterUserId: a.id, targetId } });
  const blocksOf = (a: Actor) => ctx.prisma.userBlock.findMany({ where: { blockerUserId: a.id } });
  const unblockAll = (a: Actor) => ctx.prisma.userBlock.deleteMany({ where: { blockerUserId: a.id } });

  /** A DM between two actors with one message from `from`. */
  const dm = async (from: Actor, to: Actor, body: string) => {
    const conv = await ok(from, 'post', '/social/conversations/open', { recipientUserId: to.id });
    const msg = await ok(from, 'post', `/social/conversations/${conv.id}/messages`, { body });
    return { conv, msg };
  };

  describe('user ids for blocking and reporting', () => {
    it('post and comment authors and message senders carry the user id', async () => {
      const p = await post(w.travelerA, { content: `ids ${uniq()}` });
      expect(p.author.userId).toBe(w.travelerA.id);
      const seen = (await ok(w.travelerB, 'get', '/social/feed?limit=100')).items.find((x: any) => x.id === p.id);
      expect(seen.author.userId).toBe(w.travelerA.id);

      const c = await ok(w.travelerB, 'post', `/social/posts/${p.id}/comments`, { content: 'hi' });
      expect(c.author.userId).toBe(w.travelerB.id);
      const listed = (await ok(w.travelerA, 'get', `/social/posts/${p.id}/comments`)).items.find((x: any) => x.id === c.id);
      expect(listed.author.userId).toBe(w.travelerB.id);

      const { conv, msg } = await dm(w.travelerA, w.travelerB, 'salam');
      expect(msg.sender.userId).toBe(w.travelerA.id);
      const thread = await ok(w.travelerB, 'get', `/social/conversations/${conv.id}/messages`);
      expect(thread.items.find((m: any) => m.id === msg.id).sender.userId).toBe(w.travelerA.id);
      // Still no private profile fields on the author.
      for (const k of ['phone', 'nationality', 'isSuspended', 'isShadowBanned']) expect(seen.author, k).not.toHaveProperty(k);
    });
  });

  describe('feed search', () => {
    it('matches post text and tags, case-insensitive and trimmed, within what the viewer may see', async () => {
      const token = `zq${uniq()}`;
      const byText = await post(w.travelerA, { content: `Ziyarah plan ${token.toUpperCase()} tomorrow` });
      const byTag = await post(w.travelerA, { content: 'tagged only', tags: [token] });
      const other = await post(w.travelerA, { content: `nothing to see ${uniq()}` });
      const hidden = await post(w.opA, { content: `hotels ${token}`, visibility: 'ROLE_SET', targetRoles: ['HOTEL_MANAGER'] });

      const found = await feedIds(w.travelerB, `&search=${encodeURIComponent(`  ${token}  `)}`);
      expect(found).toEqual(expect.arrayContaining([byText.id, byTag.id]));
      expect(found).not.toContain(other.id);
      // Search never widens visibility: a hotels-only post stays hidden from a traveler.
      expect(found).not.toContain(hidden.id);
      expect(await feedIds(w.hotelA, `&search=${token}`)).toContain(hidden.id);

      // Composes with the other filters.
      expect(await feedIds(w.travelerB, `&search=${token}&tag=${token}`)).toEqual([byTag.id]);
    });

    it('treats search text as data, and refuses more than 100 characters', async () => {
      const injection = await call(w.travelerB, 'get', `/social/feed?search=${encodeURIComponent(`' OR 1=1 --`)}`);
      expect(injection.status).toBe(200);
      expect(injection.body.data.items).toEqual([]);
      expect((await call(w.travelerB, 'get', `/social/feed?search=${'a'.repeat(101)}`)).status).toBe(400);
      expect((await call(w.travelerB, 'get', `/social/feed?search=${'a'.repeat(100)}`)).status).toBe(200);
    });

    it('matches %, _ and \\ literally, never as LIKE wildcards', async () => {
      const token = uniq();
      const literal = await post(w.travelerA, { content: `Ramadan deal 50%_off ${token}` });
      // Each decoy would match `50%_off` if % and _ were wildcards.
      const decoys = await Promise.all([
        post(w.travelerA, { content: `50 riyal shuttle, top off ${token}` }),
        post(w.travelerA, { content: `50%Xoff ${token}` }),
        post(w.travelerA, { content: `50_off ${token}` }),
      ]);
      const found = await feedIds(w.travelerB, `&search=${encodeURIComponent('50%_off')}`);
      expect(found).toContain(literal.id);
      for (const d of decoys) expect(found, d.body).not.toContain(d.id);

      const slash = await post(w.travelerA, { content: `path C:\\umrah\\${token}` });
      const slashDecoy = await post(w.travelerA, { content: `path C:umrah${token}` });
      const bySlash = await feedIds(w.travelerB, `&search=${encodeURIComponent(`\\umrah\\${token}`)}`);
      expect(bySlash).toEqual([slash.id]);
      expect(bySlash).not.toContain(slashDecoy.id);
    });
  });

  describe('reports', () => {
    it('files a report once per reporter and target; a repeat returns the open report', async () => {
      const p = await post(w.travelerA, { content: `spammy ${uniq()}` });
      const first = await report(w.travelerB, { targetType: 'post', targetId: p.id, reason: 'spam', note: '  link farm  ' });
      expect(first.status).toBe(201);
      expect(first.body.data).toMatchObject({ targetType: 'post', targetId: p.id, reason: 'spam', note: 'link farm', status: 'open' });
      const again = await report(w.travelerB, { targetType: 'post', targetId: p.id, reason: 'abuse' });
      expect(again.status).toBe(201);
      expect(again.body.data.id).toBe(first.body.data.id);

      const rows = await reportsBy(w.travelerB, p.id);
      expect(rows.map((r) => [r.status, r.reason, r.targetUserId])).toEqual([['open', 'spam', w.travelerA.id]]);
      // The reporter never sees who else reported, or moderation fields.
      for (const k of ['targetUserId', 'reporterUserId', 'resolvedBy', 'openKey']) expect(first.body.data, k).not.toHaveProperty(k);
    });

    it('validates the body and refuses reporting yourself or your own content', async () => {
      const p = await post(w.travelerA, { content: `own ${uniq()}` });
      const bad: Record<string, unknown>[] = [
        { targetType: 'post', targetId: p.id, reason: 'boring' },
        { targetType: 'group', targetId: p.id, reason: 'spam' },
        { targetType: 'post', targetId: 'not-a-uuid', reason: 'spam' },
        { targetType: 'post', targetId: p.id, reason: 'spam', note: 'x'.repeat(1001) },
        { targetType: 'post', reason: 'spam' },
      ];
      for (const body of bad) expect((await report(w.travelerB, body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect((await report(w.travelerA, { targetType: 'post', targetId: p.id, reason: 'spam' })).status).toBe(400);
      expect((await report(w.travelerA, { targetType: 'user', targetId: w.travelerA.id, reason: 'spam' })).status).toBe(400);
      expect(await reportsBy(w.travelerA, p.id)).toEqual([]);
      expect(await reportsBy(w.travelerB, p.id)).toEqual([]);
    });

    it('refuses, with the 404 of an unknown id, any target the reporter cannot see (other organizations included)', async () => {
      // A hotels-only post from operator A, a hotel's comment on it, a DM between operator A and hotel A,
      // and staff of operator B with no community presence.
      const hotelsOnly = await post(w.opA, { content: `hotels only ${uniq()}`, visibility: 'ROLE_SET', targetRoles: ['HOTEL_MANAGER'] });
      const comment = await ok(w.hotelA, 'post', `/social/posts/${hotelsOnly.id}/comments`, { content: 'noted' });
      const { msg } = await dm(w.opA, w.hotelA, `rates ${uniq()}`);
      const unknown = randomUUID();

      const targets: [string, string][] = [
        ['post', hotelsOnly.id],
        ['comment', comment.id],
        ['message', msg.id],
        ['user', outsiderId],
        ['post', unknown],
        ['comment', unknown],
        ['message', unknown],
        ['user', unknown],
      ];
      for (const [targetType, targetId] of targets) {
        const res = await report(w.travelerA, { targetType, targetId, reason: 'abuse' });
        expect(res.status, `${targetType} ${targetId}`).toBe(404);
        expect(await reportsBy(w.travelerA, targetId)).toEqual([]);
      }
      // The same targets are reportable by someone who can see them.
      expect((await report(w.hotelB, { targetType: 'post', targetId: hotelsOnly.id, reason: 'other' })).status).toBe(201);
      expect((await report(w.hotelA, { targetType: 'message', targetId: msg.id, reason: 'spam' })).status).toBe(201);
    });

    it('the moderation queue is for platform admins only; dismissing closes the report and allows a new one', async () => {
      const p = await post(w.travelerA, { content: `queue ${uniq()}` });
      const filed = (await report(w.travelerB, { targetType: 'post', targetId: p.id, reason: 'inappropriate' })).body.data;

      for (const a of [w.travelerA, w.travelerB, w.opA, w.hotelA]) {
        expect((await call(a, 'get', '/social/reports')).status, a.email).toBe(403);
        expect((await call(a, 'patch', `/social/reports/${filed.id}`, { status: 'dismissed' })).status, a.email).toBe(403);
      }
      expect((await ctx.prisma.contentReport.findUniqueOrThrow({ where: { id: filed.id } })).status).toBe('open');

      const queue = await ok(w.superAdmin, 'get', '/social/reports?status=open&limit=100');
      const item = queue.items.find((r: any) => r.id === filed.id);
      expect(item).toMatchObject({
        reason: 'inappropriate',
        reporter: { id: w.travelerB.id },
        targetUser: { userId: w.travelerA.id },
        target: { excerpt: p.body, hidden: false },
      });
      expect((await call(w.superAdmin, 'get', '/social/reports?status=closed')).status).toBe(400);
      expect((await call(w.superAdmin, 'patch', `/social/reports/${filed.id}`, { status: 'open' })).status).toBe(400);
      expect((await call(w.superAdmin, 'patch', `/social/reports/${filed.id}`, { status: 'dismissed', hideTarget: true })).status).toBe(400);

      const dismissed = await ok(w.superAdmin, 'patch', `/social/reports/${filed.id}`, { status: 'dismissed' });
      expect(dismissed).toMatchObject({ id: filed.id, status: 'dismissed' });
      const again = await call(w.superAdmin, 'patch', `/social/reports/${filed.id}`, { status: 'actioned' });
      expect([again.status, again.body.error.code]).toEqual([409, 'REPORT_ALREADY_RESOLVED']);
      expect(await feedIds(w.travelerB)).toContain(p.id);

      const refiled = (await report(w.travelerB, { targetType: 'post', targetId: p.id, reason: 'spam' })).body.data;
      expect(refiled.id).not.toBe(filed.id);
      expect((await reportsBy(w.travelerB, p.id)).map((r) => r.status).sort()).toEqual(['dismissed', 'open']);
      expect((await call(w.superAdmin, 'patch', `/social/reports/${randomUUID()}`, { status: 'dismissed' })).status).toBe(404);
    });

    it('tells the moderator when a post or comment was edited after the report, not before it', async () => {
      const queued = async (id: string) =>
        (await ok(w.superAdmin, 'get', '/social/reports?status=open&limit=100')).items.find((r: any) => r.id === id).target;
      const p = await post(w.travelerA, { content: `first ${uniq()}` });
      await ok(w.travelerA, 'put', `/social/posts/${p.id}`, { content: `before the report ${uniq()}` });
      const c = await ok(w.travelerA, 'post', `/social/posts/${p.id}/comments`, { body: `comment ${uniq()}` });
      const onPost = (await report(w.travelerB, { targetType: 'post', targetId: p.id, reason: 'abuse' })).body.data;
      const onComment = (await report(w.travelerB, { targetType: 'comment', targetId: c.id, reason: 'abuse' })).body.data;
      expect((await queued(onPost.id)).editedAfterReport).toBe(false);
      expect((await queued(onComment.id)).editedAfterReport).toBe(false);

      const text = `after the report ${uniq()}`;
      await ok(w.travelerA, 'put', `/social/posts/${p.id}`, { content: text });
      await ok(w.travelerA, 'put', `/social/posts/${p.id}/comments/${c.id}`, { body: text });
      expect(await queued(onPost.id)).toMatchObject({ excerpt: text, editedAfterReport: true });
      expect(await queued(onComment.id)).toMatchObject({ excerpt: text, editedAfterReport: true });
    });

    it('actioned with hideTarget hides a post, comment or message, or suspends a user, and settles every open report of it', async () => {
      // Post: reported by two people, hidden once.
      const p = await post(w.travelerA, { content: `remove me ${uniq()}` });
      const r1 = (await report(w.travelerB, { targetType: 'post', targetId: p.id, reason: 'abuse' })).body.data;
      const r2 = (await report(w.hotelA, { targetType: 'post', targetId: p.id, reason: 'spam' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${r1.id}`, { status: 'actioned', hideTarget: true });
      expect(await feedIds(w.travelerB)).not.toContain(p.id);
      expect((await call(w.travelerB, 'get', `/social/posts/${p.id}`)).status).toBe(404);
      expect(await ctx.prisma.post.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ moderationStatus: 'REJECTED', moderatedBy: w.superAdmin.id });
      expect(await ctx.prisma.contentReport.findUniqueOrThrow({ where: { id: r2.id } })).toMatchObject({ status: 'actioned', targetHidden: true, openKey: null });

      // Actioned without hiding leaves the target in place.
      const kept = await post(w.travelerA, { content: `warned ${uniq()}` });
      const r3 = (await report(w.travelerB, { targetType: 'post', targetId: kept.id, reason: 'other' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${r3.id}`, { status: 'actioned' });
      expect(await feedIds(w.travelerB)).toContain(kept.id);

      // Comment.
      const host = await post(w.travelerB, { content: `host ${uniq()}` });
      const c = await ok(w.travelerA, 'post', `/social/posts/${host.id}/comments`, { content: 'rude' });
      const rc = (await report(w.travelerB, { targetType: 'comment', targetId: c.id, reason: 'abuse' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${rc.id}`, { status: 'actioned', hideTarget: true });
      expect((await ok(w.travelerB, 'get', `/social/posts/${host.id}/comments`)).items.map((x: any) => x.id)).not.toContain(c.id);

      // Message.
      const { conv, msg } = await dm(w.travelerA, w.travelerB, `abuse ${uniq()}`);
      const rm = (await report(w.travelerB, { targetType: 'message', targetId: msg.id, reason: 'abuse' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${rm.id}`, { status: 'actioned', hideTarget: true });
      expect((await ok(w.travelerB, 'get', `/social/conversations/${conv.id}/messages`)).items.map((m: any) => m.id)).not.toContain(msg.id);
      expect((await ctx.prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).deletedAt).not.toBeNull();

      // User.
      const ru = (await report(w.travelerB, { targetType: 'user', targetId: w.hotelA.id, reason: 'impersonation' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${ru.id}`, { status: 'actioned', hideTarget: true });
      expect((await ctx.prisma.socialAccount.findFirstOrThrow({ where: { userId: w.hotelA.id } })).isSuspended).toBe(true);
      expect((await call(w.travelerB, 'post', '/social/conversations/open', { recipientUserId: w.hotelA.id })).status).toBe(404);
      await ctx.prisma.socialAccount.updateMany({ where: { userId: w.hotelA.id }, data: { isSuspended: false } });
    });

    it('a suspended user\'s content disappears for others, and they can no longer reach anyone', async () => {
      const [bad, reader] = [w.hotelA, w.travelerB];
      await unblockAll(reader);
      const badPost = await post(bad, { content: `suspended author ${uniq()}` });
      const host = await post(reader, { content: `host ${uniq()}` });
      const badComment = await ok(bad, 'post', `/social/posts/${host.id}/comments`, { content: 'from the suspended user' });
      const { conv } = await dm(bad, reader, `before ${uniq()}`);
      const requests = () => ctx.prisma.connection.count({ where: { requesterId: bad.id, recipientId: w.travelerA.id } });
      const [messagesBefore, requestsBefore] = [await ctx.prisma.message.count({ where: { conversationId: conv.id } }), await requests()];

      const filed = (await report(reader, { targetType: 'user', targetId: bad.id, reason: 'abuse' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${filed.id}`, { status: 'actioned', hideTarget: true });
      try {
        expect(await feedIds(reader)).not.toContain(badPost.id);
        expect((await call(reader, 'get', `/social/posts/${badPost.id}`)).status).toBe(404);
        const comments = await ok(reader, 'get', `/social/posts/${host.id}/comments`);
        expect(comments.items.map((x: any) => x.id)).not.toContain(badComment.id);
        // The author still sees their own post.
        expect(await feedIds(bad)).toContain(badPost.id);

        const attempts: [string, Record<string, unknown>][] = [
          ['/social/posts', { type: 'UPDATE', content: 'again' }],
          [`/social/posts/${host.id}/comments`, { content: 'again' }],
          [`/social/posts/${host.id}/react`, { type: 'LIKE', active: true }],
          [`/social/conversations/${conv.id}/messages`, { body: 'again' }],
          ['/social/conversations/open', { recipientUserId: w.travelerA.id }],
          ['/connections/request', { recipientId: w.travelerA.id, message: 'again' }],
        ];
        for (const [path, body] of attempts) {
          const res = await call(bad, 'post', path, body);
          expect([res.status, res.body.error?.code], path).toEqual([403, 'ACCOUNT_SUSPENDED']);
        }
        expect(await ctx.prisma.message.count({ where: { conversationId: conv.id } })).toBe(messagesBefore);
        expect(await requests()).toBe(requestsBefore);
      } finally {
        await ctx.prisma.socialAccount.updateMany({ where: { userId: bad.id }, data: { isSuspended: false } });
      }
      expect(await feedIds(reader)).toContain(badPost.id);
    });
  });

  describe('moderator alerts and undo', () => {
    const alertsOf = (a: Actor) =>
      ctx.prisma.notification.findMany({
        where: { recipientId: a.id, type: 'SYSTEM', data: { path: ['kind'], equals: 'content_report' } },
        orderBy: { createdAt: 'desc' },
      });
    const auditOf = (reportId: string) =>
      ctx.prisma.auditLog.findMany({ where: { resource: 'content_report', resourceId: reportId }, orderBy: { occurredAt: 'asc' } });
    const removeVia = async (targetType: string, targetId: string) => {
      const filed = (await report(w.travelerB, { targetType, targetId, reason: 'abuse' })).body.data;
      await ok(w.superAdmin, 'patch', `/social/reports/${filed.id}`, { status: 'actioned', hideTarget: true });
      return filed.id as string;
    };
    const restore = (a: Actor, id: string, reason = 'removed by mistake') => call(a, 'post', `/social/reports/${id}/restore`, { reason });

    it('a new report alerts platform administrators once until the alert is read, and never names the reporter', async () => {
      await ctx.prisma.notification.deleteMany({ where: { recipientId: w.superAdmin.id, type: 'SYSTEM' } });
      const [p1, p2, p3] = [await post(w.travelerA, { content: `a1 ${uniq()}` }), await post(w.travelerA, { content: `a2 ${uniq()}` }), await post(w.travelerA, { content: `a3 ${uniq()}` })];
      expect((await report(w.travelerB, { targetType: 'post', targetId: p1.id, reason: 'spam' })).status).toBe(201);
      const [first, ...others] = await alertsOf(w.superAdmin);
      expect(others).toEqual([]);
      expect(first).toMatchObject({ link: '/admin-reports', actorId: null, readAt: null });
      expect(JSON.stringify(first)).not.toContain(w.travelerB.id);

      await report(w.travelerB, { targetType: 'post', targetId: p2.id, reason: 'spam' });
      expect(await alertsOf(w.superAdmin)).toHaveLength(1);

      await ctx.prisma.notification.update({ where: { id: first.id }, data: { readAt: new Date() } });
      // A repeat of an open report is not news; a new one is.
      await report(w.travelerB, { targetType: 'post', targetId: p2.id, reason: 'spam' });
      expect(await alertsOf(w.superAdmin)).toHaveLength(1);
      await report(w.travelerB, { targetType: 'post', targetId: p3.id, reason: 'spam' });
      expect(await alertsOf(w.superAdmin)).toHaveLength(2);
      for (const a of [w.travelerA, w.opA]) expect(await alertsOf(a), a.email).toEqual([]);
    });

    it('restores a removed post, comment and message and lifts a suspension, each with an audit record', async () => {
      const p = await post(w.travelerA, { content: `restore me ${uniq()}` });
      const host = await post(w.travelerB, { content: `host ${uniq()}` });
      const c = await ok(w.travelerA, 'post', `/social/posts/${host.id}/comments`, { content: 'fine after all' });
      const { conv, msg } = await dm(w.travelerA, w.travelerB, `fine ${uniq()}`);
      const comments = async () => (await ok(w.travelerB, 'get', `/social/posts/${host.id}/comments`)).items.map((x: any) => x.id);
      const messages = async () => (await ok(w.travelerB, 'get', `/social/conversations/${conv.id}/messages`)).items.map((x: any) => x.id);
      const suspended = async () => (await ctx.prisma.socialAccount.findFirstOrThrow({ where: { userId: w.hotelA.id } })).isSuspended;

      const cases: [string, string, () => Promise<boolean>][] = [
        ['post', p.id, async () => (await feedIds(w.travelerB)).includes(p.id)],
        ['comment', c.id, async () => (await comments()).includes(c.id)],
        ['message', msg.id, async () => (await messages()).includes(msg.id)],
        ['user', w.hotelA.id, async () => !(await suspended())],
      ];
      try {
        for (const [type, targetId, visible] of cases) {
          const id = await removeVia(type, targetId);
          expect(await visible(), `${type} hidden`).toBe(false);
          const res = await restore(w.superAdmin, id);
          expect(res.status, type).toBe(201);
          expect(await visible(), `${type} restored`).toBe(true);
          expect(await ctx.prisma.contentReport.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'actioned', targetHidden: false });

          const trail = await auditOf(id);
          expect(trail.map((r) => (r.metadata as any).decision), type).toEqual(['hide_target', 'restore_target']);
          expect(trail[1]).toMatchObject({
            actorId: w.superAdmin.id, beforeState: { targetHidden: true }, afterState: { targetHidden: false },
            metadata: { reason: 'removed by mistake', targetType: type, targetId },
          });
          const again = await restore(w.superAdmin, id);
          expect([again.status, again.body.error.code], type).toEqual([409, 'NOTHING_TO_RESTORE']);
          expect(await auditOf(id)).toHaveLength(2);
        }
      } finally {
        await ctx.prisma.socialAccount.updateMany({ where: { userId: w.hotelA.id }, data: { isSuspended: false } });
      }
    });

    it('only platform administrators restore, with a reason, and only what a report removed', async () => {
      const p = await post(w.travelerA, { content: `stay hidden ${uniq()}` });
      const id = await removeVia('post', p.id);
      for (const a of [w.travelerA, w.travelerB, w.opA, w.hotelA]) expect((await restore(a, id)).status, a.email).toBe(403);
      expect((await restore(w.superAdmin, id, '  ')).status).toBe(400);
      expect((await restore(w.superAdmin, id, 'x'.repeat(501))).status).toBe(400);
      expect((await restore(w.superAdmin, randomUUID())).status).toBe(404);
      expect(await feedIds(w.travelerB)).not.toContain(p.id);

      const kept = await post(w.travelerA, { content: `never hidden ${uniq()}` });
      const open = (await report(w.travelerB, { targetType: 'post', targetId: kept.id, reason: 'other' })).body.data;
      expect((await restore(w.superAdmin, open.id)).status).toBe(409);

      // The author's own deletion is not undone.
      await ok(w.travelerA, 'delete', `/social/posts/${p.id}`);
      expect((await restore(w.superAdmin, id)).status).toBe(201);
      expect((await call(w.travelerB, 'get', `/social/posts/${p.id}`)).status).toBe(404);
    });
  });

  describe('group discussions', () => {
    let group: { id: string };
    let groupPost: { id: string };
    let groupComment: { id: string };
    const postsSeenBy = (a: Actor) => ok(a, 'get', `/groups/${group.id}/posts?limit=50`);
    const commentIds = async (a: Actor) => (await ok(a, 'get', `/groups/posts/${groupPost.id}/comments`)).map((c: any) => c.id);
    const decide = (id: string, body: Record<string, unknown>) => ok(w.superAdmin, 'patch', `/social/reports/${id}`, body);

    beforeEach(async () => {
      group = await ok(w.opA, 'post', '/groups', { name: `Safety ${uniq()}`, visibility: 'PRIVATE' });
      await ctx.prisma.groupMember.createMany({
        data: [w.travelerA, w.travelerB].map((a) => ({ groupId: group.id, userId: a.id, role: 'MEMBER', status: 'ACTIVE' })),
      });
      groupPost = await ok(w.travelerA, 'post', `/groups/${group.id}/posts`, { body: `rude post ${uniq()}` });
      groupComment = await ok(w.travelerA, 'post', `/groups/posts/${groupPost.id}/comments`, { body: `rude comment ${uniq()}` });
    });

    it('members and the managing organization report; repeats return the open report; own content is refused', async () => {
      for (const [targetType, targetId] of [['group_post', groupPost.id], ['group_comment', groupComment.id]]) {
        const body = { targetType, targetId, reason: 'abuse' };
        const first = await report(w.travelerB, body);
        expect(first.status).toBe(201);
        expect(first.body.data).toMatchObject({ targetType, targetId, status: 'open' });
        expect((await report(w.travelerB, body)).body.data.id).toBe(first.body.data.id);
        expect((await report(w.opA, body)).status).toBe(201);
        expect((await report(w.travelerA, body)).status).toBe(400);
        const [row] = await reportsBy(w.travelerB, targetId);
        expect(row.targetUserId).toBe(w.travelerA.id);
        expect(await reportsBy(w.travelerA, targetId)).toHaveLength(0);
      }
    });

    it('answers 404 to anyone who cannot read the group, to a former member, and to a mismatched type', async () => {
      const refused = async (a: Actor, targetType: string, targetId: string) => {
        expect((await report(a, { targetType, targetId, reason: 'spam' })).status, `${a.email} ${targetType}`).toBe(404);
        expect(await reportsBy(a, targetId)).toHaveLength(0);
      };
      for (const a of [w.opB, w.hotelA]) {
        await refused(a, 'group_post', groupPost.id);
        await refused(a, 'group_comment', groupComment.id);
      }
      await ctx.prisma.groupMember.updateMany({ where: { groupId: group.id, userId: w.travelerB.id }, data: { status: 'REMOVED' } });
      await refused(w.travelerB, 'group_post', groupPost.id);
      await refused(w.travelerB, 'group_comment', groupComment.id);
      await refused(w.opA, 'group_comment', groupPost.id);
      await refused(w.opA, 'post', groupPost.id);
      await refused(w.opA, 'group_post', randomUUID());
    });

    it('a moderator removes a group comment and post for everyone, then restores them', async () => {
      const onComment = (await report(w.travelerB, { targetType: 'group_comment', targetId: groupComment.id, reason: 'abuse' })).body.data;
      const onPost = (await report(w.travelerB, { targetType: 'group_post', targetId: groupPost.id, reason: 'abuse' })).body.data;
      const second = (await report(w.opA, { targetType: 'group_post', targetId: groupPost.id, reason: 'spam' })).body.data;
      const queued = async (id: string) =>
        (await ok(w.superAdmin, 'get', '/social/reports?limit=100')).items.find((r: any) => r.id === id);
      expect(await queued(onComment.id)).toMatchObject({
        target: { excerpt: expect.stringContaining('rude comment'), hidden: false }, targetUser: { userId: w.travelerA.id },
      });

      await decide(onComment.id, { status: 'actioned', hideTarget: true });
      for (const a of [w.travelerA, w.travelerB, w.opA]) expect(await commentIds(a), a.email).toEqual([]);
      expect((await postsSeenBy(w.travelerB)).items[0].commentCount).toBe(0);

      await decide(onPost.id, { status: 'actioned', hideTarget: true });
      expect((await queued(second.id)).status).toBe('actioned');
      expect((await queued(onPost.id)).target).toMatchObject({ hidden: true });
      for (const a of [w.travelerA, w.travelerB, w.opA]) {
        expect(await postsSeenBy(a), a.email).toMatchObject({ items: [], total: 0 });
        expect((await call(a, 'get', `/groups/posts/${groupPost.id}/comments`)).status).toBe(404);
        expect((await call(a, 'post', `/groups/posts/${groupPost.id}/comments`, { body: 'still here?' })).status).toBe(404);
      }
      expect((await ok(w.opA, 'get', `/groups/${group.id}`))._count.posts).toBe(0);

      await ok(w.superAdmin, 'post', `/social/reports/${onPost.id}/restore`, { reason: 'Removed by mistake' });
      await ok(w.superAdmin, 'post', `/social/reports/${onComment.id}/restore`, { reason: 'Removed by mistake' });
      expect((await postsSeenBy(w.travelerB)).items).toEqual([expect.objectContaining({ id: groupPost.id, commentCount: 1 })]);
      expect(await commentIds(w.travelerB)).toEqual([groupComment.id]);
    });

    it('dismissing leaves the group post in place', async () => {
      const filed = (await report(w.travelerB, { targetType: 'group_post', targetId: groupPost.id, reason: 'other' })).body.data;
      expect((await decide(filed.id, { status: 'dismissed' })).status).toBe('dismissed');
      expect((await postsSeenBy(w.travelerB)).total).toBe(1);
    });

    it('a suspended member reads the group but cannot write in it', async () => {
      await ctx.prisma.socialAccount.updateMany({ where: { userId: w.travelerA.id }, data: { isSuspended: true } });
      try {
        for (const path of [`/groups/${group.id}/posts`, `/groups/posts/${groupPost.id}/comments`]) {
          const res = await call(w.travelerA, 'post', path, { body: 'again' });
          expect(res.status, path).toBe(403);
          expect(JSON.stringify(res.body)).toContain('ACCOUNT_SUSPENDED');
        }
        expect((await postsSeenBy(w.travelerA)).total).toBe(1);
        expect(await ctx.prisma.groupPostComment.count({ where: { postId: groupPost.id } })).toBe(1);
      } finally {
        await ctx.prisma.socialAccount.updateMany({ where: { userId: w.travelerA.id }, data: { isSuspended: false } });
      }
    });

    it('a block hides that person in the discussion from the blocker only, and they can still be reported', async () => {
      const reply = await ok(w.travelerB, 'post', `/groups/posts/${groupPost.id}/comments`, { body: 'mine' });
      const other = await ok(w.opA, 'post', `/groups/${group.id}/posts`, { body: 'Bus leaves at 6' });
      await ok(w.travelerA, 'post', `/groups/posts/${other.id}/comments`, { body: 'rude again' });
      await ok(w.travelerB, 'post', '/social/blocks', { userId: w.travelerA.id });
      await ok(w.opA, 'post', '/social/blocks', { userId: w.travelerA.id });
      try {
        const seen = await postsSeenBy(w.travelerB);
        expect(seen).toMatchObject({ total: 1, items: [{ id: other.id, commentCount: 0 }] });
        expect(await commentIds(w.travelerB)).toEqual([reply.id]);
        // The group's managers keep seeing everything, whoever they blocked.
        expect((await postsSeenBy(w.opA)).total).toBe(2);
        expect((await postsSeenBy(w.travelerA)).total).toBe(2);
        expect((await report(w.travelerB, { targetType: 'group_post', targetId: groupPost.id, reason: 'abuse' })).status).toBe(201);
      } finally {
        await unblockAll(w.travelerB);
        await unblockAll(w.opA);
      }
    });
  });

  describe('word filter', () => {
    const insults = ['you BITCH', 'يا شَرموطة'];
    const refusedText = async (a: Actor, method: Method, path: string, body: Record<string, unknown>) => {
      const res = await call(a, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'CONTENT_NOT_ALLOWED', message: expect.stringContaining('Please edit it and try again') });
    };

    it('refuses a blocked word in new and edited posts, tags and comments, and stores nothing', async () => {
      const mine = await post(w.travelerA, { content: 'Umrah tips' });
      const comment = await ok(w.travelerA, 'post', `/social/posts/${mine.id}/comments`, { content: 'More soon' });
      const count = () => Promise.all([ctx.prisma.post.count(), ctx.prisma.comment.count()]);
      const before = await count();
      for (const text of insults) {
        await refusedText(w.travelerA, 'post', '/social/posts', { type: 'UPDATE', content: text });
        await refusedText(w.travelerA, 'put', `/social/posts/${mine.id}`, { content: text });
        await refusedText(w.travelerA, 'post', `/social/posts/${mine.id}/comments`, { content: text });
        await refusedText(w.travelerA, 'put', `/social/posts/${mine.id}/comments/${comment.id}`, { content: text });
      }
      await refusedText(w.travelerA, 'post', '/social/posts', { type: 'UPDATE', content: 'fine', tags: ['bitch'] });
      expect(await count()).toEqual(before);
      expect((await ctx.prisma.post.findUniqueOrThrow({ where: { id: mine.id } })).body).toBe('Umrah tips');
      expect((await ctx.prisma.comment.findUniqueOrThrow({ where: { id: comment.id } })).body).toBe('More soon');
    });

    it('refuses a blocked word in group discussions, from managers too', async () => {
      const group = await ok(w.opA, 'post', '/groups', { name: `Filter ${uniq()}`, visibility: 'PRIVATE' });
      const first = await ok(w.opA, 'post', `/groups/${group.id}/posts`, { body: 'الحافلة بعد صلاة الفجر' });
      for (const body of insults) {
        await refusedText(w.opA, 'post', `/groups/${group.id}/posts`, { body });
        await refusedText(w.opA, 'post', `/groups/posts/${first.id}/comments`, { body });
      }
      expect(await ctx.prisma.groupPost.count({ where: { groupId: group.id } })).toBe(1);
      expect(await ctx.prisma.groupPostComment.count({ where: { postId: first.id } })).toBe(0);
    });

    it('refuses a blocked word in a profile, a poll and a new account name, and stores nothing', async () => {
      const profile = await ok(w.travelerA, 'put', '/social/accounts/me', { bio: 'Third Umrah this year', city: 'Doha' });
      const group = await ok(w.opA, 'post', '/groups', { name: `Polls ${uniq()}`, visibility: 'PRIVATE' });
      for (const text of insults) {
        for (const field of ['displayName', 'headline', 'bio', 'city']) await refusedText(w.travelerA, 'put', '/social/accounts/me', { [field]: text });
        await refusedText(w.travelerA, 'put', '/social/accounts/me', { travelInterests: ['UMRAH', text] });
        await refusedText(w.opA, 'post', `/groups/${group.id}/polls`, { question: text, options: ['6am', '7am'] });
        await refusedText(w.opA, 'post', `/groups/${group.id}/polls`, { question: 'When?', options: ['6am', text] });
      }
      expect(await ok(w.travelerA, 'get', '/social/accounts/me')).toMatchObject({ displayName: profile.displayName, bio: 'Third Umrah this year', city: 'Doha' });
      expect(await ctx.prisma.groupPoll.count({ where: { groupId: group.id } })).toBe(0);

      const email = `name-${uniq()}@people.test`;
      const signUp = { email, password: 'Long-Enough-2026', firstName: 'Bitch', lastName: 'Name', acceptTerms: true };
      const res = await ctx.http().post(api('/auth/register')).send(signUp);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error.code).toBe('CONTENT_NOT_ALLOWED');
      expect(await ctx.prisma.user.count({ where: { email } })).toBe(0);
    });

    it('platform administrators maintain the list; a change applies at once and is audited', async () => {
      const word = `zz${uniq()}`;
      const old = await post(w.travelerA, { content: `before ${word}` });
      const added = await ok(w.superAdmin, 'post', '/social/blocked-terms', { term: ` ${word.toUpperCase()} ` });
      expect((await ok(w.superAdmin, 'get', '/social/blocked-terms')).map((t: any) => t.id)).toContain(added.id);
      expect((await call(w.superAdmin, 'post', '/social/blocked-terms', { term: word })).status).toBe(409);
      await refusedText(w.travelerB, 'post', '/social/posts', { type: 'UPDATE', content: `a ${word}!` });
      // An older post keeps its text, and its other settings can still change.
      await ok(w.travelerA, 'put', `/social/posts/${old.id}`, { content: `before ${word}`, visibility: 'PUBLIC' });

      await ok(w.superAdmin, 'delete', `/social/blocked-terms/${added.id}`);
      expect((await call(w.superAdmin, 'delete', `/social/blocked-terms/${added.id}`)).status).toBe(404);
      await post(w.travelerB, { content: `a ${word}!` });
      const log = await ctx.prisma.auditLog.findMany({ where: { resource: 'blocked_term', resourceId: added.id } });
      expect(log.map((l) => l.action).sort()).toEqual(['CREATE', 'DELETE']);
    });

    it('nobody else reads or changes the list, and unusable terms are refused', async () => {
      const [any] = await ok(w.superAdmin, 'get', '/social/blocked-terms');
      const before = await ctx.prisma.blockedTerm.count();
      for (const a of [w.travelerA, w.opA, w.hotelA]) {
        expect((await call(a, 'get', '/social/blocked-terms')).status).toBe(403);
        expect((await call(a, 'post', '/social/blocked-terms', { term: 'umrah' })).status).toBe(403);
        expect((await call(a, 'delete', `/social/blocked-terms/${any.id}`)).status).toBe(403);
      }
      for (const term of ['', ' a ', '!!!', 'aaaa', 'x'.repeat(101)]) {
        expect((await call(w.superAdmin, 'post', '/social/blocked-terms', { term })).status, term).toBe(400);
      }
      expect(await ctx.prisma.blockedTerm.count()).toBe(before);
    });
  });

  describe('blocks', () => {
    it('hides the blocked user\'s posts, comments and messages from the blocker, refuses DMs with 403 BLOCKED, and unblocking restores', async () => {
      const [a, b] = [w.travelerA, w.travelerB];
      await unblockAll(a);
      await unblockAll(b);
      const aPost = await post(a, { content: `before the block ${uniq()}` });
      const bPost = await post(b, { content: `b's post ${uniq()}` });
      const aComment = await ok(a, 'post', `/social/posts/${bPost.id}/comments`, { content: 'from a' });
      const { conv, msg } = await dm(a, b, `hello ${uniq()}`);

      const blocked = await call(b, 'post', '/social/blocks', { userId: a.id });
      expect(blocked.status).toBe(201);
      expect(blocked.body.data).toMatchObject({ userId: a.id, displayName: 'traveler-a Fixture' });
      // Idempotent: one row, first date kept.
      expect((await call(b, 'post', '/social/blocks', { userId: a.id })).status).toBe(201);
      expect((await blocksOf(b)).map((r) => r.blockedUserId)).toEqual([a.id]);
      expect((await ok(b, 'get', '/social/blocks')).map((x: any) => x.userId)).toEqual([a.id]);
      // A block list is private to its owner.
      expect(await ok(a, 'get', '/social/blocks')).toEqual([]);

      // Content is hidden from the blocker.
      expect(await feedIds(b)).not.toContain(aPost.id);
      expect(await feedIds(b, `&search=${encodeURIComponent(aPost.body)}`)).toEqual([]);
      expect((await call(b, 'get', `/social/posts/${aPost.id}`)).status).toBe(404);
      const bComments = await ok(b, 'get', `/social/posts/${bPost.id}/comments`);
      expect(bComments.items.map((x: any) => x.id)).not.toContain(aComment.id);
      expect((await ok(b, 'get', `/social/posts/${bPost.id}`)).commentCount).toBe(0);
      expect((await ok(b, 'get', '/social/conversations')).items.map((x: any) => x.id)).not.toContain(conv.id);
      expect((await ok(b, 'get', `/social/conversations/${conv.id}/messages`)).items.map((m: any) => m.id)).not.toContain(msg.id);
      expect((await ok(b, 'get', '/social/discover/people?limit=50')).map((p: any) => p.userId)).not.toContain(a.id);
      // ...but not from the blocked user, who still sees the blocker's public post.
      expect(await feedIds(a)).toContain(bPost.id);

      // DMs are refused in both directions with one code.
      const messagesBefore = await ctx.prisma.message.count({ where: { conversationId: conv.id } });
      const heardBefore = await ctx.prisma.notification.count({ where: { recipientId: b.id, actorId: a.id } });
      for (const [actor, attempt] of [
        [a, () => call(a, 'post', `/social/conversations/${conv.id}/messages`, { body: 'are you there?' })],
        [b, () => call(b, 'post', `/social/conversations/${conv.id}/messages`, { body: 'no' })],
        [a, () => call(a, 'post', '/social/conversations/open', { recipientUserId: b.id })],
        [b, () => call(b, 'post', '/social/conversations/open', { recipientUserId: a.id })],
      ] as [Actor, () => Promise<any>][]) {
        const res = await attempt();
        expect([res.status, res.body.error?.code], actor.email).toEqual([403, 'BLOCKED']);
      }
      expect(await ctx.prisma.message.count({ where: { conversationId: conv.id } })).toBe(messagesBefore);

      // The blocker hears nothing from the blocked user.
      await ok(a, 'post', `/social/posts/${bPost.id}/react`, { type: 'LIKE' });
      expect(await ctx.prisma.notification.count({ where: { recipientId: b.id, actorId: a.id } })).toBe(heardBefore);

      // The blocker can still report the user they blocked.
      expect((await report(b, { targetType: 'post', targetId: aPost.id, reason: 'abuse' })).status).toBe(201);

      // Unblocking (twice: idempotent) restores everything.
      expect((await call(b, 'delete', `/social/blocks/${a.id}`)).status).toBe(200);
      const twice = await call(b, 'delete', `/social/blocks/${a.id}`);
      expect([twice.status, twice.body.data]).toEqual([200, { userId: a.id, blocked: false }]);
      expect(await blocksOf(b)).toEqual([]);
      expect(await feedIds(b)).toContain(aPost.id);
      expect((await ok(b, 'get', `/social/conversations/${conv.id}/messages`)).items.map((m: any) => m.id)).toContain(msg.id);
      await ok(a, 'post', `/social/conversations/${conv.id}/messages`, { body: 'after the unblock' });
    });

    it('refuses blocking yourself, bad ids, unknown users and other organizations\' staff without a community presence', async () => {
      const b = w.travelerB;
      await unblockAll(b);
      expect((await call(b, 'post', '/social/blocks', { userId: b.id })).status).toBe(400);
      expect((await call(b, 'post', '/social/blocks', { userId: 'nope' })).status).toBe(400);
      expect((await call(b, 'post', '/social/blocks', {})).status).toBe(400);
      expect((await call(b, 'post', '/social/blocks', { userId: randomUUID() })).status).toBe(404);
      expect((await call(b, 'post', '/social/blocks', { userId: outsiderId })).status).toBe(404);
      expect((await call(b, 'delete', '/social/blocks/nope')).status).toBe(400);
      expect(await blocksOf(b)).toEqual([]);
    });

    it('saving still works with a block in place, and a blocked user\'s post cannot be saved', async () => {
      const [a, b] = [w.travelerA, w.travelerB];
      await unblockAll(b);
      const blockedPost = await post(a, { content: `to save ${uniq()}` });
      const otherPost = await post(w.opA, { content: `also to save ${uniq()}` });
      await ok(b, 'post', '/social/blocks', { userId: a.id });
      expect((await call(b, 'post', `/social/posts/${blockedPost.id}/save`, { saved: true })).status).toBe(404);
      expect(await ok(b, 'post', `/social/posts/${otherPost.id}/save`, { saved: true })).toEqual({ saved: true, saveCount: 1 });
      await ok(b, 'delete', `/social/blocks/${a.id}`);
      expect(await ok(b, 'post', `/social/posts/${blockedPost.id}/save`, { saved: true })).toEqual({ saved: true, saveCount: 1 });
    });

    it('a block stops connection requests in both directions and hides a pending one from the blocker', async () => {
      const [from, blocker] = [w.transportB, w.visaB];
      const pair = { OR: [{ requesterId: from.id, recipientId: blocker.id }, { requesterId: blocker.id, recipientId: from.id }] };
      for (const x of [from, blocker]) await ok(x, 'get', '/social/accounts/me');
      await ctx.prisma.connection.deleteMany({ where: pair });
      await unblockAll(blocker);
      const pendingIds = async () => ((await ok(blocker, 'get', '/connections/pending')).items as any[]).map((r) => r.requesterId);
      try {
        await ok(from, 'post', '/connections/request', { recipientId: blocker.id, message: 'hello' });
        expect(await pendingIds()).toContain(from.id);
        await ok(blocker, 'post', '/social/blocks', { userId: from.id });
        expect(await pendingIds()).not.toContain(from.id);

        await ctx.prisma.connection.deleteMany({ where: pair });
        const heardBefore = await ctx.prisma.notification.count({ where: { recipientId: blocker.id, actorId: from.id } });
        expect((await call(from, 'post', '/connections/request', { recipientId: blocker.id, message: 'again' })).status).toBe(409);
        expect((await call(blocker, 'post', '/connections/request', { recipientId: from.id })).status).toBe(409);
        expect(await ctx.prisma.connection.count({ where: pair })).toBe(0);
        expect(await ctx.prisma.notification.count({ where: { recipientId: blocker.id, actorId: from.id } })).toBe(heardBefore);
      } finally {
        await unblockAll(blocker);
        await ctx.prisma.connection.deleteMany({ where: pair });
      }
    });

    it('a block across organizations works the same: a hotel manager blocks an operator admin', async () => {
      const [hotel, op] = [w.hotelA, w.opA];
      await unblockAll(hotel);
      const opPost = await post(op, { content: `operator news ${uniq()}` });
      expect(await feedIds(hotel)).toContain(opPost.id);
      await ok(hotel, 'post', '/social/blocks', { userId: op.id });
      expect(await feedIds(hotel)).not.toContain(opPost.id);
      const res = await call(op, 'post', '/social/conversations/open', { recipientUserId: hotel.id });
      expect([res.status, res.body.error?.code]).toEqual([403, 'BLOCKED']);
      await ok(hotel, 'delete', `/social/blocks/${op.id}`);
    });

    it('a group invitation from someone you blocked does not reach you, and the sender is not told', async () => {
      const group = await ok(w.opA, 'post', '/groups', { name: `Invites ${uniq()}`, visibility: 'PRIVATE' });
      await ok(w.travelerB, 'post', '/social/blocks', { userId: w.opA.id });
      const text = `please join ${uniq()}`;
      const invite = await ok(w.opA, 'post', `/groups/${group.id}/invites`, { inviteeEmail: w.travelerB.email, message: text });
      expect(invite).toMatchObject({ status: 'PENDING', notified: 1 });
      expect(await ctx.prisma.notification.count({ where: { recipientId: w.travelerB.id, body: text } })).toBe(0);
      const mine = async () => ((await ok(w.travelerB, 'get', '/groups/invites/mine')) as any[]).map((i) => i.id);
      expect(await mine()).not.toContain(invite.id);
      await unblockAll(w.travelerB);
      expect(await mine()).toContain(invite.id);
    });
  });
});
