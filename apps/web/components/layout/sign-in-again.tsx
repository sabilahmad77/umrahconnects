'use client';

import { useEffect, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Alert, Button, Input } from '@/components/ui/system';
import { apiClient, refreshAccessToken } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error';
import { clearAuth, decodeJwt, setToken, type StoredUser } from '@/lib/auth';
import { loadSessionUser } from '@/lib/session';
import { onSessionMessage, publishSession } from '@/lib/session-channel';
import { onSignInAgain, signedInAgain } from '@/lib/sign-in-again';

/**
 * Covers the page when the session ended while something was typed. The page stays underneath,
 * so a half-filled form is still there after the same person signs in, and the save that found
 * the session ended goes through by itself.
 */
export function SignInAgain({ user }: { user: StoredUser }) {
  const [open, setOpen] = useState(false);
  useEffect(() => onSignInAgain(setOpen), []);
  return open ? <Cover user={user} /> : null;
}

function Cover({ user }: { user: StoredUser }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // The same person signed in on another tab: this one goes on with that session.
  useEffect(() => onSessionMessage((message) => {
    if (message.type === 'token' && decodeJwt(message.token)?.sub === user.id) {
      setToken(message.token);
      signedInAgain(message.token);
    } else if (message.type === 'signed-in' && message.sub === user.id) {
      void refreshAccessToken().then((token) => { if (token) signedInAgain(token); });
    }
  }), [user.id]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!password) return setError('Enter your password.');
    setBusy(true);
    setError('');
    try {
      const { data } = await apiClient.post('/auth/login', { email: user.email, password, ...(user.tenantId ? { tenantId: user.tenantId } : {}) });
      const token = data.data.accessToken as string;
      setToken(token);
      publishSession({ type: 'token', token });
      // Puts back what this browser remembers about the account; the page itself is still there.
      await loadSessionUser().catch(() => undefined);
      signedInAgain(token);
    } catch (e) {
      setError(apiErrorMessage(e, 'Sign-in failed. Check your password and try again.'));
      setBusy(false);
    }
  };

  const signOut = () => {
    clearAuth();
    window.location.href = '/login';
  };

  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-sign-in-again
          data-not-work
          aria-describedby="sign-in-again-text"
          className="fixed inset-0 z-[90] flex overflow-y-auto bg-ivory p-4 outline-none"
        >
          <div className="m-auto w-full max-w-sm rounded-xl border border-gray-200 bg-white p-5">
            <DialogPrimitive.Title className="text-lg font-semibold text-gray-900">Sign in again</DialogPrimitive.Title>
            <p id="sign-in-again-text" className="mt-1 text-sm text-gray-600">
              Your session has ended. What you typed is still here: sign in to continue.
            </p>
            <p className="mt-4 break-words text-sm font-semibold text-gray-900">{user.email}</p>
            {user.hasPassword !== false && (
              <form noValidate onSubmit={(event) => void signIn(event)} className="mt-3 space-y-3">
                <input type="email" name="email" autoComplete="username" value={user.email} readOnly hidden />
                <label className="block text-sm font-medium text-gray-700">
                  Password
                  <Input type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1" />
                </label>
                {error && <Alert title={error} />}
                <Button type="submit" busy={busy} className="w-full">Sign in</Button>
              </form>
            )}
            <a href="/login" target="_blank" rel="noopener" className="uc-button uc-button-secondary mt-3 w-full">
              {user.hasPassword === false ? 'Sign in with Google (new tab)' : 'Sign in another way (new tab)'}
            </a>
            <Button variant="quiet" disabled={busy} onClick={signOut} className="mt-2 w-full">Sign out</Button>
            <p className="mt-1 text-center text-xs text-gray-600">Signing out closes this page. What you typed is lost.</p>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
