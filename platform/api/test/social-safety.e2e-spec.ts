import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, TestContext } from './app';
import { Actor, bearer, buildWorld, World } from './fixtures';

/**
 * Safety (Google Play User Generated Content policy), end to end over HTTP:
 * reports of posts, comments, messages and users; user blocks; the platform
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
      // Leave no block or suspension behind for the next spec file.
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
      expect((await ok(b, 'get', '/social/blocks')).items.map((x: any) => x.userId)).toEqual([a.id]);
      // A block list is private to its owner.
      expect((await ok(a, 'get', '/social/blocks')).items).toEqual([]);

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
  });
});
