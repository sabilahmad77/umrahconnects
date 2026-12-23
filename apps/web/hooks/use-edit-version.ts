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
