import { useState } from 'react';
import { apiClient, describeApiError } from '@/lib/api';
import { CHANGED_MEANWHILE, pickRecord, rebaseDraft } from '@/lib/pure/edits';

/**
 * A form that adds or edits one record. An edit starts from the record as it was opened, not from
 * the live one, and `version` goes back with the save, so the server can refuse to replace a
 * change somebody else made meanwhile. After such a refusal `load` fetches their version and
 * keeps everything typed here.
 *
 * `path` answers with the record, or with a list that holds it.
 */
export function useEditForm<D extends object>(opened: any | undefined, toDraft: (item?: any) => D, path?: string) {
  const [base, setBase] = useState(() => ({ item: opened, draft: toDraft(opened) }));
  const [d, setD] = useState(base.draft);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(false);
  const [merged, setMerged] = useState<{ before: D; latest: D } | null>(null);

  const fail = (e: unknown, prefix = '') => {
    const info = describeApiError(e);
    const changed = info.code === CHANGED_MEANWHILE && !!path;
    setConflict(changed);
    setError(changed ? null : prefix + info.message);
  };
  const load = async () => {
    if (!path || loading) return;
    setLoading(true);
    try {
      const item = pickRecord((await apiClient.get(path)).data?.data, base.item.id);
      if (!item) throw new Error('gone');
      const latest = toDraft(item);
      setD((typed) => rebaseDraft(base.draft, typed, latest));
      setMerged({ before: base.draft, latest });
      setBase({ item, draft: latest });
      setConflict(false);
      setError(null);
    } catch (e) {
      setError(e instanceof Error && e.message === 'gone' ? 'This record no longer exists.' : describeApiError(e).message);
    } finally {
      setLoading(false);
    }
  };
  /** Part of the form was saved and it stays open: the next save starts from there. */
  const saved = (item: any) => setBase({ item, draft: toDraft(item) });

  return {
    d, setD, item: base.item, version: base.item?.rowVersion as number | undefined, error, setError, fail, saved,
    notice: { conflict, loading, load: () => void load(), merged, shown: d, dismiss: () => setMerged(null) },
  };
}
