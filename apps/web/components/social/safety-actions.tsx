'use client';

import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Button, Dialog, Radio, Textarea } from '@/components/ui/system';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { apiErrorMessage } from '@/lib/api-error';
import { useBlockUser, useReport, useUnblockUser } from '@/hooks/use-safety';
import { MAX_REPORT_NOTE, REPORT_REASONS, TARGET_NOUN, type ReportReason, type ReportTargetType } from '@/lib/safety';

export interface ReportTarget {
  targetType: ReportTargetType;
  targetId: string;
  /** Whose content it is, for the dialog's wording. */
  name?: string;
}

/** Report one post, comment, message or profile. Any 2xx counts: a repeat report returns the open one. */
export function ReportDialog({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const report = useReport();
  const inFlight = useRef(false);
  const [reason, setReason] = useState<ReportReason | ''>('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const noteId = useId();
  const noun = TARGET_NOUN[target.targetType];

  const submit = async () => {
    if (inFlight.current || !reason) return;
    inFlight.current = true;
    setProblem('');
    try {
      await report.mutateAsync({ targetType: target.targetType, targetId: target.targetId, reason, note });
      toast.success(`Reported. Thank you — our moderators will review this ${noun}.`);
      onClose();
    } catch (error) {
      setProblem(apiErrorMessage(error, 'Your report could not be sent. Try again.'));
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !report.isPending && onClose()}
      title={`Report this ${noun}`}
      description={target.name ? `Tell us what is wrong with this ${noun} from ${target.name}. They are not told who reported it.` : `Tell us what is wrong with this ${noun}. The author is not told who reported it.`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-4"
      >
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-gray-800">Reason</legend>
          {REPORT_REASONS.map((r) => (
            <label key={r.value} className="flex items-center gap-3 text-sm text-gray-800">
              <Radio name="report-reason" value={r.value} checked={reason === r.value} onChange={() => setReason(r.value)} />
              {r.label}
            </label>
          ))}
        </fieldset>
        <div>
          <label htmlFor={noteId} className="mb-2 block text-sm font-medium text-gray-700">
            Anything else we should know? (optional)
          </label>
          <Textarea id={noteId} value={note} maxLength={MAX_REPORT_NOTE} rows={3} onChange={(e) => setNote(e.target.value)} />
        </div>
        {problem && <Alert title="Not reported">{problem}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={report.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={report.isPending} disabled={!reason}>
            Send report
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Report and block for any piece of community content. Render `dialogs` once in the component;
 * call `openReport` / `block` from its menu.
 */
export function useSafetyActions() {
  const { ask, dialog: confirmDialog } = useConfirm();
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const blockUser = useBlockUser();
  const unblockUser = useUnblockUser();
  const blocking = useRef(false);

  const block = async (userId: string, name = 'this person') => {
    if (blocking.current) return;
    const ok = await ask({
      title: `Block ${name}?`,
      body: `You won’t see their posts or comments, and neither of you can message the other. They can still see what you post. They are not told. You can unblock them in Settings.`,
      cta: 'Block',
    });
    if (!ok) return;
    blocking.current = true;
    try {
      await blockUser.mutateAsync(userId);
      toast.success(name === 'this person' ? 'Blocked' : `${name} is blocked`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'They could not be blocked. Try again.'));
    } finally {
      blocking.current = false;
    }
  };

  const unblock = async (userId: string, name = 'this person') => {
    try {
      await unblockUser.mutateAsync(userId);
      toast.success(name === 'this person' ? 'Unblocked' : `${name} is unblocked`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'They could not be unblocked. Try again.'));
    }
  };

  const dialogs = (
    <>
      {confirmDialog}
      {target && <ReportDialog target={target} onClose={() => setTarget(null)} />}
    </>
  );
  return { openReport: setTarget, block, unblock, unblocking: unblockUser.isPending, dialogs };
}
