'use client';

import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button, Card, EmptyState, Input, LoadingState, QueryFailure } from '@/components/ui/system';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useAddBlockedTerm, useBlockedTerms, useRemoveBlockedTerm, type BlockedTerm } from '@/hooks/use-moderation';
import { apiErrorMessage } from '@/lib/api-error';

/** The words and phrases the community refuses, maintained by platform administrators. */
export function BlockedTermsPanel() {
  const terms = useBlockedTerms();
  const add = useAddBlockedTerm();
  const remove = useRemoveBlockedTerm();
  const { ask, dialog } = useConfirm();
  const [term, setTerm] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!term.trim()) return;
    try {
      await add.mutateAsync(term.trim());
      setTerm('');
      toast.success('Added to the blocked words');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'The word could not be added. Try again.'));
    }
  };

  const drop = async (t: BlockedTerm) => {
    if (!(await ask({ title: 'Allow this again?', body: `People will be able to post “${t.term}”.`, cta: 'Allow' }))) return;
    try {
      await remove.mutateAsync(t.id);
      toast.success('Removed from the blocked words');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'The word could not be removed. Try again.'));
    }
  };

  return (
    <Card>
      {dialog}
      <h2 className="text-sm font-semibold text-gray-900">Blocked words</h2>
      <p className="mt-1 text-sm text-gray-600">
        Posts, comments, group discussions, polls and profiles containing these words or phrases are refused, and the author is told which word to change.
        Only whole words match, so add each form you want to block. Avoid words that also have an ordinary meaning.
      </p>
      <form onSubmit={submit} className="mt-3 flex flex-wrap gap-2">
        <Input aria-label="Word or phrase to block" dir="auto" maxLength={100} value={term} onChange={(e) => setTerm(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" busy={add.isPending} disabled={term.trim().length < 2}>Block</Button>
      </form>
      <div className="mt-4">
        {terms.error ? (
          <QueryFailure error={terms.error} onRetry={() => { void terms.refetch(); }} />
        ) : terms.isLoading ? (
          <LoadingState label="Loading blocked words…" />
        ) : !terms.data?.length ? (
          <EmptyState title="No words are blocked." />
        ) : (
          <details>
            <summary className="cursor-pointer text-sm text-gray-800">Show the list ({terms.data.length})</summary>
            <ul className="mt-3 flex flex-wrap gap-2">
              {terms.data.map((t) => (
                <li key={t.id} className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-1 text-sm text-gray-800">
                  <bdi>{t.term}</bdi>
                  <Button type="button" variant="secondary" aria-label={`Allow ${t.term}`} onClick={() => { void drop(t); }}>Allow</Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}
