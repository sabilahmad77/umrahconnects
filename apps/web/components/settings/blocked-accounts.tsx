'use client';

import { Button, LoadingState, QueryFailure } from '@/components/ui/system';
import { useBlocks } from '@/hooks/use-safety';
import { useSafetyActions } from '@/components/social/safety-actions';
import { initialsOf } from '@/components/social/social-utils';

/** People this account has blocked (C15), each with Unblock. */
export function BlockedAccountsSection() {
  const blocks = useBlocks();
  const safety = useSafetyActions();

  return (
    <section aria-labelledby="blocked-accounts-title">
      {safety.dialogs}
      <h2 id="blocked-accounts-title" className="text-lg font-semibold">
        Blocked accounts
      </h2>
      <p className="mt-1 text-sm text-gray-600">People you block can’t message you, and you won’t see each other’s posts or comments.</p>
      <div className="mt-4">
        {blocks.error ? (
          <QueryFailure error={blocks.error} onRetry={() => blocks.refetch()} />
        ) : blocks.isLoading ? (
          <LoadingState label="Loading blocked accounts…" />
        ) : !blocks.data?.length ? (
          <p className="text-sm text-gray-600">You haven’t blocked anyone.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {blocks.data.map((b) => (
              <li key={b.userId} className="flex items-center justify-between gap-3 py-3">
                <span className="flex min-w-0 items-center gap-3">
                  <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xs font-bold text-gray-600">
                    {initialsOf(b.displayName)}
                  </span>
                  <span className="truncate text-sm font-medium text-gray-900">{b.displayName}</span>
                </span>
                <Button variant="secondary" disabled={safety.unblocking} onClick={() => safety.unblock(b.userId, b.displayName)}>
                  Unblock<span className="sr-only"> {b.displayName}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
