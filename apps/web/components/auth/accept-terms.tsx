'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAuthContext } from '@/components/providers/auth-provider';
import { Alert, Button, Checkbox } from '@/components/ui/system';
import { apiClient } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error';
import type { StoredUser } from '@/lib/auth';

/**
 * Stands in for the workspace until somebody who joined without being asked has accepted the
 * terms (`termsRequired` in GET /auth/me). They can also sign out, or delete the account
 * in Settings, the one page that stays open.
 */
export function AcceptTerms({ user }: { user: StoredUser }) {
  const { logout, setUser } = useAuthContext();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!accepted) return setProblem('Agree to the Terms and Privacy Policy to continue.');
    setBusy(true);
    setProblem('');
    try {
      await apiClient.post('/auth/accept-terms', { acceptTerms: true });
      setUser({ ...user, termsRequired: false });
    } catch (error) {
      setProblem(apiErrorMessage(error, 'We could not save your answer. Try again.'));
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-ivory p-4">
      <form onSubmit={submit} noValidate className="uc-card w-full max-w-md space-y-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900">Before you continue</h1>
          <p className="mt-2 text-sm leading-relaxed text-gray-700">
            Your account was created without asking you to agree to our Terms and Privacy Policy. Please read them and agree to use Umrah Connect.
          </p>
        </div>
        <div className="flex items-start gap-2.5">
          <Checkbox id="accept-terms" checked={accepted} onChange={(e) => { setAccepted(e.target.checked); setProblem(''); }} className="mt-0.5 shrink-0" />
          <label htmlFor="accept-terms" className="text-sm text-gray-700">
            I agree to the <Link href="/terms" target="_blank" className="text-brand-600 underline">Terms</Link> and the{' '}
            <Link href="/privacy" target="_blank" className="text-brand-600 underline">Privacy Policy</Link>.
          </label>
        </div>
        {problem && <Alert title={problem} />}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={busy}>Continue</Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void logout()}>Sign out</Button>
        </div>
        <p className="text-sm text-gray-600">
          If you do not agree, you can delete your account in <Link href="/settings" className="underline">Settings</Link>.
        </p>
      </form>
    </main>
  );
}
