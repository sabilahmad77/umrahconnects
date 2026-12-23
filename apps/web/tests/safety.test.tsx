import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * C15 — report and block, against the safety lane's contract (mocked here):
 *   POST /social/reports { targetType: post|comment|message|user, targetId, reason, note? } → 2xx, repeat is idempotent
 *   POST /social/blocks { userId } · DELETE /social/blocks/:userId · GET /social/blocks
 *   a DM to someone who blocked the sender → 403 BLOCKED
 */
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock('../lib/api', () => ({ apiClient: { get: api.get, post: api.post, delete: api.delete } }));

const blocks = vi.hoisted(() => ({ data: [] as any[], isLoading: false, error: null as unknown }));
vi.mock('../hooks/use-safety', () => ({
  useBlocks: () => ({ ...blocks, refetch: vi.fn() }),
  useReport: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBlockUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUnblockUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import {
  BLOCKED_MESSAGE,
  BLOCKS_PATH,
  REPORT_REASONS,
  REPORTS_PATH,
  blockUser,
  isBlockedRefusal,
  listBlocks,
  reportBody,
  sendFailureMessage,
  sendReport,
  unblockUser,
} from '../lib/safety';
import { BlockedAccountsSection } from '../components/settings/blocked-accounts';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const refused = (status: number, code?: string, message?: string) => ({ response: { status, data: { success: false, error: { ...(code ? { code } : {}), ...(message ? { message } : {}) } } } });

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.delete.mockReset();
  blocks.data = [];
  blocks.isLoading = false;
  blocks.error = null;
});

describe('report request (C15)', () => {
  it('offers exactly the contract reasons, lowercase', () => {
    expect(REPORT_REASONS.map((r) => r.value)).toEqual(['spam', 'abuse', 'inappropriate', 'impersonation', 'other']);
  });

  it('posts targetType, targetId, reason and a trimmed note', async () => {
    api.post.mockResolvedValue({ status: 201, data: { success: true, data: { id: 'r1' } } });
    await sendReport({ targetType: 'comment', targetId: 'c1', reason: 'abuse', note: '  insults in Arabic  ' });
    expect(REPORTS_PATH).toBe('/social/reports');
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/social/reports', { targetType: 'comment', targetId: 'c1', reason: 'abuse', note: 'insults in Arabic' });
  });

  it('leaves an empty note out of the body', () => {
    expect(reportBody({ targetType: 'user', targetId: 'u9', reason: 'spam', note: '   ' })).toEqual({ body: { targetType: 'user', targetId: 'u9', reason: 'spam' } });
  });

  it('refuses a note over 1000 characters and an unknown reason without calling the API', async () => {
    expect(reportBody({ targetType: 'post', targetId: 'p1', reason: 'other', note: 'x'.repeat(1001) })).toHaveProperty('problem');
    expect(reportBody({ targetType: 'post', targetId: 'p1', reason: 'SPAM' as any })).toHaveProperty('problem');
    await expect(sendReport({ targetType: 'post', targetId: 'p1', reason: 'HATE' as any })).rejects.toThrow('Choose a reason.');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('a repeat report (the existing open report, 200) resolves like a new one', async () => {
    api.post.mockResolvedValue({ status: 200, data: { success: true, data: { id: 'r1', status: 'OPEN' } } });
    await expect(sendReport({ targetType: 'post', targetId: 'p1', reason: 'spam' })).resolves.toBeUndefined();
  });
});

describe('block requests (C15)', () => {
  it('blocks by userId', async () => {
    api.post.mockResolvedValue({ data: { success: true, data: { userId: 'u2', displayName: 'Bilal', avatarUrl: null, blockedAt: '2026-12-22T09:00:00.000Z' } } });
    const res = await blockUser('u2');
    expect(BLOCKS_PATH).toBe('/social/blocks');
    expect(api.post).toHaveBeenCalledWith('/social/blocks', { userId: 'u2' });
    expect(res.userId).toBe('u2');
  });

  it('unblocks with DELETE /social/blocks/:userId', async () => {
    api.delete.mockResolvedValue({ data: { success: true, data: { userId: 'u2', blocked: false } } });
    await expect(unblockUser('u2')).resolves.toEqual({ userId: 'u2', blocked: false });
    expect(api.delete).toHaveBeenCalledWith('/social/blocks/u2');
  });

  it('lists blocks from GET /social/blocks', async () => {
    api.get.mockResolvedValue({ data: { success: true, data: { items: [{ userId: 'u2', displayName: 'Bilal', avatarUrl: null, blockedAt: '2026-12-22T09:00:00.000Z' }], total: 1 } } });
    const list = await listBlocks();
    expect(list.map((b) => b.userId)).toEqual(['u2']);
    expect(api.get).toHaveBeenCalledWith('/social/blocks');
  });

  it('reads the list when the API sends a plain array', async () => {
    api.get.mockResolvedValue({ data: { success: true, data: [{ userId: 'u3', displayName: 'Member', avatarUrl: null, blockedAt: '2026-12-22T09:00:00.000Z' }] } });
    expect((await listBlocks()).map((b) => b.userId)).toEqual(['u3']);
  });

  it('an empty list is an empty array in either shape', async () => {
    for (const data of [{ items: [], total: 0 }, []]) {
      api.get.mockResolvedValue({ data: { success: true, data } });
      await expect(listBlocks()).resolves.toEqual([]);
    }
  });
});

describe('a direct message to someone who blocked you (C15)', () => {
  it('recognises only 403 BLOCKED', () => {
    expect(isBlockedRefusal(refused(403, 'BLOCKED'))).toBe(true);
    expect(isBlockedRefusal(refused(403, 'FORBIDDEN'))).toBe(false);
    expect(isBlockedRefusal(refused(400, 'BLOCKED'))).toBe(false);
    expect(isBlockedRefusal(new Error('Network Error'))).toBe(false);
  });

  it("says “You can’t message this person” for BLOCKED, and the server's message otherwise", () => {
    expect(sendFailureMessage(refused(403, 'BLOCKED', 'Recipient blocked you'))).toBe(BLOCKED_MESSAGE);
    expect(BLOCKED_MESSAGE).toBe('You can’t message this person.');
    expect(sendFailureMessage(refused(400, 'VALIDATION', 'Message is too long'))).toBe('Message is too long');
  });
});

describe('Blocked accounts in Settings (C15)', () => {
  it('lists each blocked person with Unblock', () => {
    blocks.data = [{ userId: 'u2', displayName: 'Bilal Rahman', avatarUrl: null, blockedAt: '2026-12-22T09:00:00.000Z' }];
    const html = renderToStaticMarkup(<BlockedAccountsSection />);
    expect(html).toContain('Blocked accounts');
    expect(html).toContain('Bilal Rahman');
    expect(html).toMatch(/<button[^>]*>Unblock<span class="sr-only"> Bilal Rahman<\/span><\/button>/);
  });

  it('a blocked person without a profile can still be unblocked', () => {
    blocks.data = [{ userId: 'u3', displayName: null, avatarUrl: null, blockedAt: '2026-12-22T09:00:00.000Z' }];
    expect(renderToStaticMarkup(<BlockedAccountsSection />)).toMatch(/Unblock<span class="sr-only"> Community member<\/span>/);
  });

  it('says what a block does, and no more: it hides their posts from you, not yours from them', () => {
    expect(renderToStaticMarkup(<BlockedAccountsSection />)).toContain('neither of you can message the other');
    for (const file of ['components/settings/blocked-accounts.tsx', 'components/social/safety-actions.tsx']) expect(read(file)).not.toMatch(/each other’s/);
  });

  it('says when nobody is blocked', () => {
    expect(renderToStaticMarkup(<BlockedAccountsSection />)).toContain('You haven’t blocked anyone.');
  });

  it('Settings shows the section to members who can read the community', () => {
    const settings = read('app/(dashboard)/settings/page.tsx');
    expect(settings).toMatch(/can\('social:post:read'\) && \(\s*<Card>\s*<BlockedAccountsSection \/>/);
  });
});

describe('report and block are offered on every surface (C15)', () => {
  it('posts: Report post for others’ posts, Block when the author userId is known', () => {
    const src = read('components/social/post-card.tsx');
    expect(src).toMatch(/!post\.isMine && \(/);
    expect(src).toContain("safety.openReport({ targetType: 'post', targetId: post.id, name })");
    expect(src).toContain('safety.block(authorUserId, name)');
    expect(src).toContain('{safety.dialogs}');
  });

  it('comments: Report and Block on comments by others', () => {
    const src = read('components/social/post-comments.tsx');
    expect(src).toContain("safety.openReport({ targetType: 'comment', targetId: comment.id, name })");
    expect(src).toMatch(/!comment\.isMine && authorUserId && \(/);
    expect(src).toContain('{safety.dialogs}');
  });

  it('messages: report the person or one message, block them, and show BLOCKED on send', () => {
    const src = read('components/messages/messages-view.tsx');
    expect(src).toContain("safety.openReport({ targetType: 'user', targetId: otherUserId, name: title })");
    expect(src).toContain("safety.openReport({ targetType: 'message', targetId: m.id, name: m.sender?.displayName })");
    expect(src).toContain('safety.block(otherUserId, title)');
    expect(src).toContain('toast.error(sendFailureMessage(error))');
    expect(src).toContain('otherUserId={activeConversation?.other?.userId}');
  });

  it('profiles: Report profile and Block on each person in Discover', () => {
    const src = read('components/discover/discover-view.tsx');
    expect(src).toContain("safety.openReport({ targetType: 'user', targetId: p.userId, name: p.displayName })");
    expect(src).toContain('safety.block(p.userId, p.displayName)');
  });

  it('the report dialog sends once, treats any success as reported, and has no duplicate-report error path', () => {
    const src = read('components/social/safety-actions.tsx');
    expect(src).toMatch(/if \(inFlight\.current \|\| !reason\) return;/);
    expect(src).toContain('toast.success(`Reported.');
    expect(src).not.toMatch(/409|REPORT_EXISTS/);
  });
});
