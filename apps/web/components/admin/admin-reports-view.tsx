'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog, type ConfirmSpec } from '@/components/ui/confirm-dialog';
import { Badge, Button, Card, EmptyState, LoadingState, PageHeader, Pagination, QueryFailure } from '@/components/ui/system';
import { BlockedTermsPanel } from './blocked-terms-panel';
import { useContentReports, useResolveReport, useRestoreReport, type ContentReport, type ReportStatus } from '@/hooks/use-moderation';
import { momentDateTime } from '@/lib/dates';

const TABS: { value: ReportStatus; label: string; empty: string }[] = [
  { value: 'open', label: 'Open', empty: 'No reports are waiting for review.' },
  { value: 'actioned', label: 'Actioned', empty: 'No reports have been actioned.' },
  { value: 'dismissed', label: 'Dismissed', empty: 'No reports have been dismissed.' },
];

const NOUN: Record<ContentReport['targetType'], string> = {
  post: 'post', comment: 'comment', message: 'message', user: 'account', group_post: 'group post', group_comment: 'group comment',
};

const REASON: Record<string, string> = {
  spam: 'Spam or a scam',
  abuse: 'Harassment, hate or threats',
  inappropriate: 'Inappropriate or offensive content',
  impersonation: 'Pretending to be someone else',
  other: 'Something else',
};

/** Reports of posts, comments, messages and people, with the decision and its undo. */
export function AdminReportsView() {
  const [status, setStatus] = useState<ReportStatus>('open');
  const [page, setPage] = useState(1);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const reports = useContentReports({ status, page });
  const resolve = useResolveReport();
  const restore = useRestoreReport();
  const tab = TABS.find((t) => t.value === status)!;

  const removal = (r: ContentReport): ConfirmSpec => ({
    title: r.targetType === 'user' ? 'Suspend this account?' : `Remove this ${NOUN[r.targetType]}?`,
    body: r.targetType === 'user'
      ? 'Their posts and comments are hidden from others, and they can no longer post, comment, react, follow, connect or message. Every open report of this account is closed. You can lift the suspension later.'
      : `The ${NOUN[r.targetType]} is hidden from other people, and every open report of it is closed. You can restore it later.`,
    cta: r.targetType === 'user' ? 'Suspend account' : `Remove ${NOUN[r.targetType]}`,
    tone: 'danger',
    onConfirm: async () => {
      await resolve.mutateAsync({ id: r.id, status: 'actioned', hideTarget: true });
      toast.success(r.targetType === 'user' ? 'Account suspended' : `The ${NOUN[r.targetType]} was removed`);
    },
  });

  const closing = (r: ContentReport, to: 'actioned' | 'dismissed'): ConfirmSpec => ({
    title: to === 'dismissed' ? 'Dismiss this report?' : 'Mark this report as handled?',
    body: to === 'dismissed'
      ? 'Nothing is removed. Use this when the report does not break the community rules.'
      : 'Nothing is removed. Use this when you dealt with the problem in another way.',
    cta: to === 'dismissed' ? 'Dismiss report' : 'Mark as handled',
    onConfirm: async () => {
      await resolve.mutateAsync({ id: r.id, status: to });
      toast.success(to === 'dismissed' ? 'Report dismissed' : 'Report marked as handled');
    },
  });

  const undo = (r: ContentReport): ConfirmSpec => ({
    title: r.targetType === 'user' ? 'Lift this suspension?' : `Restore this ${NOUN[r.targetType]}?`,
    body: r.targetType === 'user'
      ? 'Their posts and comments are visible again, and they can use the community as before.'
      : `Other people can see the ${NOUN[r.targetType]} again, unless its author has deleted it.`,
    cta: r.targetType === 'user' ? 'Lift suspension' : `Restore ${NOUN[r.targetType]}`,
    reasonLabel: 'Reason, kept in the audit log',
    reasonPlaceholder: 'e.g. Removed by mistake',
    onConfirm: async (reason) => {
      await restore.mutateAsync({ id: r.id, reason: reason ?? '' });
      toast.success(r.targetType === 'user' ? 'Suspension lifted' : `The ${NOUN[r.targetType]} was restored`);
    },
  });

  return (
    <div className="space-y-5 pb-10">
      <PageHeader title="Content reports" description="Posts, comments, messages, group discussions and people reported by members of the community." />

      <div role="group" aria-label="Report status" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Button key={t.value} type="button" variant={t.value === status ? 'primary' : 'secondary'} aria-pressed={t.value === status}
            onClick={() => { setStatus(t.value); setPage(1); }}>
            {t.label}
          </Button>
        ))}
      </div>

      {reports.error ? (
        <QueryFailure error={reports.error} onRetry={() => { void reports.refetch(); }} />
      ) : reports.isLoading ? (
        <LoadingState label="Loading reports…" />
      ) : !reports.data?.items.length ? (
        <EmptyState title={tab.empty} />
      ) : (
        <ul className="space-y-3">
          {reports.data.items.map((r) => (
            <li key={r.id}>
              <Card>
                <ReportDetails report={r} />
                <div className="mt-4 flex flex-wrap gap-2">
                  {r.status === 'open' && (
                    <>
                      <Button type="button" variant="danger" onClick={() => setConfirm(removal(r))}>
                        {r.targetType === 'user' ? 'Suspend account' : `Remove ${NOUN[r.targetType]}`}
                      </Button>
                      <Button type="button" variant="secondary" onClick={() => setConfirm(closing(r, 'actioned'))}>Mark as handled</Button>
                      <Button type="button" variant="secondary" onClick={() => setConfirm(closing(r, 'dismissed'))}>Dismiss</Button>
                    </>
                  )}
                  {r.targetHidden && (
                    <Button type="button" variant="secondary" onClick={() => setConfirm(undo(r))}>
                      {r.targetType === 'user' ? 'Lift suspension' : `Restore ${NOUN[r.targetType]}`}
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {!!reports.data && (reports.data.totalPages > 1 || page > 1) && (
        <Pagination page={page} pages={reports.data.totalPages} onChange={setPage} />
      )}
      <BlockedTermsPanel />
      {confirm && <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}

function ReportDetails({ report: r }: { report: ContentReport }) {
  const reporter = [r.reporter?.firstName, r.reporter?.lastName].filter(Boolean).join(' ') || 'A member';
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-gray-900">{REASON[r.reason] ?? r.reason}</h2>
        <Badge>Reported {NOUN[r.targetType]}</Badge>
        {r.target?.hidden && <Badge tone="danger">{r.targetType === 'user' ? 'Suspended' : 'Removed'}</Badge>}
        {r.target?.editedAfterReport && <Badge>Edited after the report</Badge>}
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm text-gray-800">
        {r.target ? r.target.excerpt || '(No text)' : 'This content no longer exists.'}
      </p>
      {r.note && <p className="mt-2 break-words text-sm text-gray-600">Reporter’s note: {r.note}</p>}
      <p className="mt-2 text-xs text-gray-600">
        {r.targetType !== 'user' && <>Written by {r.targetUser?.displayName ?? 'an unknown account'} · </>}
        Reported by {reporter} · {momentDateTime(r.createdAt)}
      </p>
    </>
  );
}
