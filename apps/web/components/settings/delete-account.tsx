'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { deleteAccount, deletionProblem, type DeletionProblem } from '@/lib/account-deletion';
import { googleStartUrl } from '@/lib/google-sign-in';
import { endLocalSession } from '@/lib/session';
import { Alert, Button, Dialog, Input } from '@/components/ui/system';

/** After signing in with Google again, the person comes back here to finish. */
export const DELETE_REAUTH_RETURN = '/settings';

/**
 * "Delete account" in Settings (C14). The server decides: it checks the password (or, for a
 * Google-only account, how recent the Google sign-in is), refuses an organization's only
 * administrator and platform administrators, and a 204 means every session of the account is
 * already revoked, so this browser signs out too.
 */
export function DeleteAccountSection({ hasPassword, isPlatform = false }: { hasPassword: boolean; isPlatform?: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<DeletionProblem | null>(null);
  const inFlight = useRef(false);
  const blocked = isPlatform || problem?.kind === 'not-allowed';

  const close = () => {
    if (busy) return;
    setOpen(false);
    setPassword('');
    setProblem(null);
  };

  const confirmDeletion = async () => {
    if (inFlight.current || (hasPassword && !password)) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await deleteAccount(hasPassword ? password : undefined);
      endLocalSession('account-deleted');
    } catch (e) {
      setProblem(deletionProblem(e));
      setBusy(false);
      inFlight.current = false;
    }
  };

  return (
    <div className="space-y-3" aria-labelledby="delete-account-title">
      <h2 id="delete-account-title" className="text-lg font-semibold">
        Delete account
      </h2>
      {isPlatform ? (
        <p className="text-sm text-gray-700">Platform administrator accounts can’t be deleted from Settings.</p>
      ) : (
        <>
          <p className="text-sm text-gray-700">
            Deletes your Umrah Connect account and signs you out on every device. This cannot be undone. If you are the
            only administrator of an organization with other members, make another member an administrator on the Team page first. Records an organization keeps about your trips belong to that
            organization. <Link href="/account/delete" className="font-medium text-brand-600 underline">What deletion means</Link>
          </p>
          {!hasPassword && (
            <p className="text-sm text-gray-700">
              This account signs in with Google. If your last Google sign-in was more than 10 minutes ago, you’ll be asked to sign
              in with Google again first.
            </p>
          )}
          <Button variant="danger" onClick={() => setOpen(true)}>
            Delete account
          </Button>
        </>
      )}
      <Dialog
        open={open && !isPlatform}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        title="Delete your account?"
        description={
          hasPassword
            ? 'Enter your password to confirm. Your account is deleted and every device is signed out.'
            : 'Your account is deleted and every device is signed out.'
        }
      >
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void confirmDeletion(); }}>
          {problem && (
            <Alert title={problem.title}>
              {problem.body}
              {problem.kind === 'reauth' && (
                <a href={googleStartUrl(DELETE_REAUTH_RETURN)} className="uc-button uc-button-secondary mt-3 inline-flex">
                  Sign in with Google again
                </a>
              )}
            </Alert>
          )}
          {hasPassword && (
            <div>
              <label htmlFor="delete-account-password" className="mb-2 block text-sm font-medium">
                Password
              </label>
              <Input
                id="delete-account-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={problem?.kind === 'password' || undefined}
              />
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" disabled={busy} onClick={close}>
              Cancel
            </Button>
            {!blocked && (
              <Button type="submit" variant="danger" busy={busy} disabled={hasPassword && !password}>
                Delete my account
              </Button>
            )}
          </div>
        </form>
      </Dialog>
    </div>
  );
}
