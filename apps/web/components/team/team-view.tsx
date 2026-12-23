'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, Card, EmptyState, Input, LoadingState, PageHeader, QueryFailure, Select } from '@/components/ui/system';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { formatDate } from '@/components/travelers/link-presentation';
import { apiErrorMessage } from '@/lib/api-error';
import {
  useGiveMemberRole,
  useInviteMember,
  useOrganizationMembers,
  useRemoveMember,
  useTakeMemberRole,
  useWithdrawMemberInvitation,
  type MemberInvitation,
  type MemberRole,
  type OrganizationMember,
} from '@/hooks/use-members';
import { canRemoveMember, canTakeRole, rolesToGive } from './team-presentation';

/** The organization's people: who is an administrator, what each can do, and invitations to join. */
export function TeamView() {
  const team = useOrganizationMembers();
  const data = team.data;

  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-10">
      <PageHeader title="Team" description="The people in your organization and what each of them can do." />
      {team.error ? (
        <QueryFailure error={team.error} onRetry={() => team.refetch()} />
      ) : !data ? (
        <Card><LoadingState label="Loading your team…" /></Card>
      ) : (
        <>
          {!data.canManage && (
            <Alert tone="info" title="You can view the team">
              Only an administrator of your organization can invite people or change roles.
            </Alert>
          )}
          {data.canManage && <InviteForm roles={data.roles} administratorRole={data.administratorRole} />}
          <MemberList members={data.members} roles={data.roles} administratorRole={data.administratorRole} canManage={data.canManage} />
          {data.canManage && <InvitationList invitations={data.invitations} />}
        </>
      )}
    </div>
  );
}

const roleLabel = (role: MemberRole, administratorRole: string) =>
  role.name === administratorRole ? `${role.label} (administrator)` : role.label;

function InviteForm({ roles, administratorRole }: { roles: MemberRole[]; administratorRole: string }) {
  const invite = useInviteMember();
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (invite.isPending) return;
    const address = email.trim();
    if (!address || !roleId) {
      setError('Enter an email address and choose a role.');
      return;
    }
    setError('');
    try {
      await invite.mutateAsync({ email: address, roleId });
      toast.success(`Invitation sent to ${address}`);
      setEmail('');
      setRoleId('');
    } catch (e) {
      setError(apiErrorMessage(e, 'The invitation could not be sent. Try again.'));
    }
  };

  return (
    <Card>
      <h2 className="text-lg font-semibold">Invite someone</h2>
      <p className="mt-1 text-sm text-gray-600">
        We email them a link. They join after signing in with that same address, or creating an account with it.
      </p>
      <form method="post" onSubmit={submit} noValidate className="mt-4 grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="block space-y-2 text-sm font-medium" htmlFor="invite-email">
          <span>Email address</span>
          <Input id="invite-email" type="email" autoComplete="off" maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="block space-y-2 text-sm font-medium" htmlFor="invite-role">
          <span>Role</span>
          <Select id="invite-role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            <option value="">Choose a role</option>
            {roles.map((role) => (
              <option key={role.id} value={role.id}>{roleLabel(role, administratorRole)}</option>
            ))}
          </Select>
        </label>
        <Button type="submit" busy={invite.isPending}>Send invitation</Button>
      </form>
      {error && <div className="mt-4"><Alert title="Invitation not sent">{error}</Alert></div>}
    </Card>
  );
}

function MemberList({
  members,
  roles,
  administratorRole,
  canManage,
}: {
  members: OrganizationMember[];
  roles: MemberRole[];
  administratorRole: string;
  canManage: boolean;
}) {
  return (
    <Card>
      <h2 className="text-lg font-semibold">Members</h2>
      <ul className="mt-2 divide-y divide-gray-100">
        {members.map((member) => (
          <MemberRow key={member.id} member={member} roles={roles} administratorRole={administratorRole} canManage={canManage} />
        ))}
      </ul>
    </Card>
  );
}

function MemberRow({
  member,
  roles,
  administratorRole,
  canManage,
}: {
  member: OrganizationMember;
  roles: MemberRole[];
  administratorRole: string;
  canManage: boolean;
}) {
  const give = useGiveMemberRole();
  const take = useTakeMemberRole();
  const remove = useRemoveMember();
  const confirm = useConfirm();
  const [adding, setAdding] = useState('');
  const busy = give.isPending || take.isPending || remove.isPending;
  const available = canManage ? rolesToGive(member, roles) : [];
  const administrator = available.find((role) => role.name === administratorRole);

  const giveRole = async (role: MemberRole) => {
    if (role.name === administratorRole) {
      const ok = await confirm.ask({
        title: `Make ${member.name} an administrator?`,
        body: 'They will have the full access of your organization’s administrator role, including inviting people and changing roles, yours included.',
        cta: 'Make administrator',
        tone: 'default',
      });
      if (!ok) return;
    }
    try {
      await give.mutateAsync({ userId: member.id, roleId: role.id });
      setAdding('');
      toast.success(`${member.name} now has the role ${role.label}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The role was not added. Try again.'));
    }
  };

  const takeRole = async (role: MemberRole) => {
    const ok = await confirm.ask({
      title: `Remove the role ${role.label} from ${member.name}?`,
      body: 'They lose the access this role gives. They stay a member of your organization.',
      cta: 'Remove role',
    });
    if (!ok) return;
    try {
      await take.mutateAsync({ userId: member.id, roleId: role.id });
      toast.success(`Role removed from ${member.name}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The role was not removed. Try again.'));
    }
  };

  const removeMember = async () => {
    const ok = await confirm.ask({
      title: `Remove ${member.name} from your organization?`,
      body: 'They are signed out everywhere and lose access at once. Their account becomes a traveler account. Records they made stay with your organization, their offers move to you, and invitations they sent stop working.',
      cta: 'Remove from organization',
    });
    if (!ok) return;
    try {
      await remove.mutateAsync(member.id);
      toast.success(`${member.name} was removed from your organization`);
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The member was not removed. Try again.'));
    }
  };

  return (
    <li className="space-y-3 py-4">
      {confirm.dialog}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-gray-900">
            {member.name}
            {member.isYou && <span className="font-normal text-gray-600"> (you)</span>}
          </p>
          {member.email && <p className="break-all text-sm text-gray-600">{member.email}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {member.isAdministrator && <Badge tone="success">Administrator</Badge>}
          {member.status !== 'ACTIVE' && <Badge tone="warning">{member.status.toLowerCase().replace(/_/g, ' ')}</Badge>}
        </div>
      </div>
      <ul aria-label={`Roles of ${member.name}`} className="flex flex-wrap gap-2">
        {member.roles.length === 0 && <li className="text-sm text-gray-600">No role</li>}
        {member.roles.map((role) => (
          <li key={role.id} className="flex items-center gap-2 rounded-md border border-gray-200 px-3 py-1 text-sm">
            {role.label}
            {canManage && canTakeRole(member, role, roles) && (
              <Button variant="quiet" disabled={busy} onClick={() => { void takeRole(role); }}>
                Remove<span className="sr-only"> the role {role.label} from {member.name}</span>
              </Button>
            )}
          </li>
        ))}
      </ul>
      {available.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {administrator && (
            <Button variant="secondary" disabled={busy} onClick={() => { void giveRole(administrator); }}>
              Make administrator<span className="sr-only">: {member.name}</span>
            </Button>
          )}
          <Select aria-label={`Add a role to ${member.name}`} className="w-auto" value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">Add another role</option>
            {available.map((role) => (
              <option key={role.id} value={role.id}>{roleLabel(role, administratorRole)}</option>
            ))}
          </Select>
          <Button
            variant="secondary"
            disabled={busy || !adding}
            onClick={() => {
              const role = available.find((entry) => entry.id === adding);
              if (role) void giveRole(role);
            }}
          >
            Add<span className="sr-only"> the chosen role to {member.name}</span>
          </Button>
        </div>
      )}
      {canManage && canRemoveMember(member, roles) && (
        <Button variant="quiet" className="text-red-700" disabled={busy} onClick={() => { void removeMember(); }}>
          Remove from organization<span className="sr-only">: {member.name}</span>
        </Button>
      )}
    </li>
  );
}

function InvitationList({ invitations }: { invitations: MemberInvitation[] }) {
  const resend = useInviteMember();
  const withdraw = useWithdrawMemberInvitation();
  const confirm = useConfirm();
  const busy = resend.isPending || withdraw.isPending;

  const sendAgain = async (invitation: MemberInvitation) => {
    try {
      await resend.mutateAsync({ email: invitation.email, roleId: invitation.role.id });
      toast.success(`New link sent to ${invitation.email}. The earlier link no longer works.`);
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The invitation could not be sent. Try again.'));
    }
  };

  const cancel = async (invitation: MemberInvitation) => {
    const ok = await confirm.ask({
      title: `Withdraw the invitation to ${invitation.email}?`,
      body: 'The link in their email stops working. You can invite them again later.',
      cta: 'Withdraw invitation',
    });
    if (!ok) return;
    try {
      await withdraw.mutateAsync(invitation.id);
      toast.success('Invitation withdrawn');
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The invitation was not withdrawn. Try again.'));
    }
  };

  return (
    <Card>
      {confirm.dialog}
      <h2 className="text-lg font-semibold">Invitations</h2>
      {invitations.length === 0 ? (
        <EmptyState title="No invitations waiting" description="People you invite appear here until they answer." />
      ) : (
        <ul className="mt-2 divide-y divide-gray-100">
          {invitations.map((invitation) => (
            <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="min-w-0">
                <p className="break-all text-sm font-semibold text-gray-900">{invitation.email}</p>
                <p className="text-sm text-gray-600">
                  {invitation.role.label}, sent {formatDate(invitation.lastSentAt)}, {invitation.expired ? 'expired' : 'expires'}{' '}
                  {formatDate(invitation.expiresAt)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" disabled={busy} onClick={() => { void sendAgain(invitation); }}>
                  Send again<span className="sr-only"> to {invitation.email}</span>
                </Button>
                <Button variant="quiet" disabled={busy} onClick={() => { void cancel(invitation); }}>
                  Withdraw<span className="sr-only"> the invitation to {invitation.email}</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
