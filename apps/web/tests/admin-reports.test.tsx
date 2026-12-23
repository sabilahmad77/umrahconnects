import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ data: undefined as any, isLoading: false, error: null as unknown }));
const terms = vi.hoisted(() => ({ data: [{ id: 't1', term: 'rudeword', createdAt: '2026-12-23T00:00:00.000Z' }] as unknown[], isLoading: false, error: null as unknown }));
vi.mock('../hooks/use-moderation', () => ({
  useBlockedTerms: () => ({ ...terms, refetch: vi.fn() }),
  useAddBlockedTerm: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveBlockedTerm: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useContentReports: () => ({ ...queue, refetch: vi.fn() }),
  useResolveReport: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRestoreReport: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { AdminReportsView } from '../components/admin/admin-reports-view';
import { ROUTE_RULES } from '../lib/workspace-access';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'r1', targetType: 'post', targetId: 'p1', reason: 'abuse', note: 'insults', status: 'open',
  createdAt: '2026-12-22T09:00:00.000Z', resolvedAt: null,
  reporter: { id: 'u2', firstName: 'Bilal', lastName: 'Rahman' },
  targetUser: { userId: 'u1', displayName: 'Omar Said', isSuspended: false },
  target: { excerpt: 'the reported text', hidden: false }, targetHidden: false, ...over,
});
const render = (...items: unknown[]) => {
  queue.data = { items, total: items.length, page: 1, limit: 20, totalPages: 1 };
  return renderToStaticMarkup(<AdminReportsView />);
};

beforeEach(() => {
  queue.data = undefined;
  queue.isLoading = false;
  queue.error = null;
});

describe('Content reports (platform administrators)', () => {
  it('shows what was reported, by whom, and the three decisions on an open report', () => {
    const html = render(row());
    for (const text of ['Harassment, hate or threats', 'the reported text', 'insults', 'Omar Said', 'Bilal Rahman', 'Remove post', 'Mark as handled', 'Dismiss']) {
      expect(html, text).toContain(text);
    }
    expect(html).not.toContain('Restore post');
  });

  it('says when the text shown is not the text that was reported', () => {
    expect(render(row({ target: { excerpt: 'new text', hidden: false, editedAfterReport: true } }))).toContain('Edited after the report');
    expect(render(row())).not.toContain('Edited after the report');
  });

  it('offers the undo only while a removal or suspension is in force', () => {
    const removed = render(row({ status: 'actioned', targetHidden: true, target: { excerpt: 'x', hidden: true } }));
    expect(removed).toContain('Restore post');
    expect(removed).not.toContain('Remove post');
    expect(render(row({ status: 'actioned', targetType: 'user', targetHidden: true }))).toContain('Lift suspension');
    expect(render(row({ status: 'actioned' }))).not.toContain('Restore');
  });

  it('names group discussion reports, with the same decisions and undo', () => {
    expect(render(row({ targetType: 'group_post' }))).toContain('Remove group post');
    const comment = render(row({ targetType: 'group_comment', status: 'actioned', targetHidden: true }));
    expect(comment).toContain('Reported group comment');
    expect(comment).toContain('Restore group comment');
  });

  it('tells an empty queue from a failed request, and survives content that is gone', () => {
    expect(render()).toContain('No reports are waiting for review.');
    expect(render(row({ target: null, targetUser: null, reporter: null }))).toContain('This content no longer exists.');
    queue.error = { response: { status: 500 } };
    const failed = renderToStaticMarkup(<AdminReportsView />);
    expect(failed).toContain('Unable to load this information');
    expect(failed).not.toContain('No reports are waiting');
  });

  it('lists the blocked words with a way to add and to allow each', () => {
    const html = render();
    for (const text of ['Blocked words', 'Word or phrase to block', 'rudeword', 'aria-label="Allow rudeword"']) expect(html, text).toContain(text);
  });

  it('is gated by the capability the API requires, and the alert links to it', () => {
    expect(ROUTE_RULES['/admin-reports']).toEqual({ platform: true, all: ['platform:user:manage'] });
    const service = readFileSync(join(__dirname, '../../../platform/api/src/modules/social/social.service.ts'), 'utf8');
    expect(service).toContain("REPORT_QUEUE_LINK = '/admin-reports'");
  });
});
