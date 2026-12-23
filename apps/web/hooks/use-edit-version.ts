import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * The version of the record an edit form was opened with. Sent back with the save, it lets the
 * server refuse to overwrite a change someone else made in the meantime. It must not follow the
 * live record: a background refresh would bring the new version but leave the old values in the form.
 */
export function useEditVersion(record?: { rowVersion?: number } | null) {
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState(record?.rowVersion);
  return {
    opened,
    /** For forms that stay open after saving: the next save starts from what was just stored. */
    saved: (result?: { rowVersion?: number } | null) => setOpened(result?.rowVersion),
    /** Fetches the current records after a conflict, so that reopening the form shows them. */
    refused: (error: unknown) => {
      if ((error as { response?: { status?: number } })?.response?.status === 409) void queryClient.invalidateQueries();
    },
  };
}

/**
 * The values of an edit form that stays on the page beside buttons that change the same record.
 * Until something is typed the form follows the record, so issuing an invoice or submitting an
 * application next to it does not make the next save look like an outdated one.
 */
export function useRecordForm<F extends Record<string, string>, R extends { rowVersion?: number }>(record: R, toForm: (record: R) => F) {
  const version = useEditVersion(record);
  const [start, setStart] = useState(() => toForm(record));
  const [form, setForm] = useState(start);
  if (isNewer(record.rowVersion, version.opened) && Object.keys(form).every((k) => form[k] === start[k])) {
    const next = toForm(record);
    version.saved(record);
    setStart(next);
    setForm(next);
  }
  return {
    form,
    setForm,
    version,
    /** The form was stored as it is: the next save starts from here. */
    saved: (result?: { rowVersion?: number } | null) => {
      version.saved(result);
      setStart(form);
    },
  };
}

/** Never backwards: right after a save the page can still hold the record from before it. */
const isNewer = (live?: number, opened?: number) => live != null && opened != null && live > opened;
