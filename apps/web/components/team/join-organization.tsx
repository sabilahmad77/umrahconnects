'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, LoadingState, PageHeader } from '@/components/ui/system';
import { useAuthContext } from '@/components/providers/auth-provider';
import { forgetInvitation, pendingInvitation, rememberInvitation } from '@/lib/pending-invitation';
import { formatDate, readInvitationToken } from '@/components/travelers/link-presentation';
import { useAnswerMemberInvitation, usePreviewMemberInvitation, type MemberInvitationPreview } from '@/hooks/use-members';
import { endLocalSession } from '@/lib/session';
import { joinProblem, type JoinProblem } from './team-presentation';

type Phase = 'reading' | 'no-token' | 'checking' | 'ready' | 'problem' | 'declined';

/**
 * The page an organization's invitation email opens. The token leaves the
 * address bar straight away and is kept in memory, or in this browser while a
 * new account confirms its email. Joining moves the account to the
 * organization, so the server ends its sessions and the person signs in again
 * to receive the new access.
 */
export function JoinOrganization() {
  const { user, logout } = useAuthContext();
  const preview = usePreviewMemberInvitation();
  const answer = useAnswerMemberInvitation();
  const token = useRef('');
  const started = useRef(false);
  const [phase, setPhase] = useState<Phase>('reading');
  const [details, setDetails] = useState<MemberInvitationPreview | null>(null);
  const [problem, setProblem] = useState<JoinProblem | null>(null);

  const fail = (error: unknown) => {
    const body = (error as any)?.response?.data?.error;
    // A new account confirms its email in another tab: keep the invitation for when it comes back.
    if (body?.code === 'EMAIL_NOT_VERIFIED' && user) rememberInvitation(user.id, { path: '/join-organization', token: token.current });
    else if (body?.code) forgetInvitation();
    setProblem(joinProblem(body?.code, typeof body?.message === 'string' ? body.message : undefined));
    setPhase('problem');
  };

  const check = () => {
    setPhase('checking');
    preview
      .mutateAsync(token.current)
      .then((data) => { setDetails(data); setPhase('ready'); })
      .catch(fail);
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const saved = pendingInvitation(user?.id);
    token.current = readInvitationToken(window.location.search) || (saved?.path === '/join-organization' ? saved.token : '');
    // Keep the single-use token out of the address bar, history and any Referer.
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    if (!token.current) {
      setPhase('no-token');
      return;
    }
    check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const respond = async (action: 'accept' | 'decline') => {
    try {
      await answer.mutateAsync({ action, token: token.current });
      token.current = '';
      forgetInvitation();
      if (action === 'accept') endLocalSession('organization-joined');
      else setPhase('declined');
    } catch (error) {
      fail(error);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-10">
      <PageHeader title="Organization invitation" />
      {(phase === 'reading' || phase === 'checking') && <Card><LoadingState label="Checking your invitation…" /></Card>}

      {phase === 'no-token' && (
        <Alert title="Invitation link required">Open the link from the invitation email. The whole link is needed.</Alert>
      )}

      {phase === 'problem' && problem && (
        <Alert title={problem.title}>
          <p>{problem.body}</p>
          {problem.action === 'switch-account' && (
            <div className="mt-3 space-y-2">
              {user?.email && <p>You are signed in as <span className="font-semibold">{user.email}</span>.</p>}
              <Button variant="secondary" onClick={() => { void logout(); }}>Sign out</Button>
            </div>
          )}
          {problem.action === 'verify-email' && (
            <div className="mt-2 space-y-3">
              <p>Use “Resend verification email” at the top of this page if you need a new message.</p>
              <Button variant="secondary" onClick={check}>I have confirmed my email</Button>
            </div>
          )}
        </Alert>
      )}

      {phase === 'ready' && details && (
        <JoinDetails details={details} busy={answer.isPending} onAccept={() => { void respond('accept'); }} onDecline={() => { void respond('decline'); }} />
      )}

      {phase === 'declined' && (
        <Alert tone="info" title="Invitation declined">Nothing changed on your account. The organization can invite you again.</Alert>
      )}
    </div>
  );
}

/** What the person is agreeing to. Pure: props in, markup out. */
export function JoinDetails({
  details,
  busy,
  onAccept,
  onDecline,
}: {
  details: MemberInvitationPreview;
  busy?: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">Join {details.organization.name}</h2>
        <p className="mt-1 text-sm text-gray-600">Your role: {details.role.label}. This invitation expires on {formatDate(details.expiresAt)}.</p>
      </div>
      <ul className="list-disc space-y-1 pl-5 text-sm text-gray-700">
        <li>Your account moves to {details.organization.name} and opens its workspace instead of the traveler one.</li>
        <li>Its administrators will see your name and email address and can change your role.</li>
        <li>You are signed out on every device and sign in again to start.</li>
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button busy={busy} onClick={onAccept}>Join {details.organization.name}</Button>
        <Button variant="secondary" disabled={busy} onClick={onDecline}>Decline</Button>
      </div>
    </Card>
  );
}
