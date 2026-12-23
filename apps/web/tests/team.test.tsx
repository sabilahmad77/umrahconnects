import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ query: {} as any }));
const mutation = vi.hoisted(() => ({ mutateAsync: () => Promise.resolve(), isPending: false }));

vi.mock('../hooks/use-members', () => ({
  useOrganizationMembers: () => state.query,
  useInviteMember: () => mutation,
  useWithdrawMemberInvitation: () => mutation,
  useGiveMemberRole: () => mutation,
  useTakeMemberRole: () => mutation,
  useRemoveMember: () => mutation,
  usePreviewMemberInvitation: () => mutation,
  useAnswerMemberInvitation: () => mutation,
}));
vi.mock('../components/providers/auth-provider', () => ({ useAuthContext: () => ({ user: null, logout: async () => {} }) }));

import { TeamView } from '../components/team/team-view';
import { JoinDetails } from '../components/team/join-organization';
import { canRemoveMember, canTakeRole, joinProblem, rolesToGive } from '../components/team/team-presentation';
import { canOpenRoute, navigationFor } from '../lib/workspace-access';
import { signInNotice } from '../lib/session';

const admin = { id: 'r1', name: 'TENANT_ADMIN', label: 'Tenant admin' };
const agent = { id: 'r2', name: 'AGENT', label: 'Agent' };
const you = { id: 'u1', name: 'Amina', email: 'amina@example.test', status: 'ACTIVE', isYou: true, isAdministrator: true, roles: [admin] };
const other = { id: 'u2', name: 'Bilal', email: 'bilal@example.test', status: 'ACTIVE', isYou: false, isAdministrator: false, roles: [agent] };
const invitation = { id: 'i1', email: 'new@example.test', role: agent, lastSentAt: '2026-12-20T00:00:00Z', expiresAt: '2026-12-27T00:00:00Z', expired: false };
const team = (over = {}) => ({
  data: { canManage: true, administratorRole: 'TENANT_ADMIN', members: [you, other], roles: [admin, agent], invitations: [invitation], ...over },
});
const view = () => renderToStaticMarkup(<TeamView />);

beforeEach(() => { state.query = team(); });

describe('team page', () => {
  it('lets an administrator make another member an administrator, invite, resend and withdraw', () => {
    const html = view();
    expect(html).toContain('Make administrator<span class="sr-only">: Bilal</span>');
    expect(html).not.toContain(': Amina</span>');
    expect(html).toContain('Send invitation');
    expect(html).toContain('Send again');
    expect(html).toContain('Withdraw');
  });

  it('shows the members and no action to someone who cannot manage them', () => {
    state.query = team({ canManage: false, roles: [], invitations: [] });
    const html = view();
    expect(html).toContain('Bilal');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<form');
  });

  it('offers removal for other members only, and never beyond the roles you could give', () => {
    const html = view();
    expect(html).toContain('Remove from organization<span class="sr-only">: Bilal</span>');
    expect(html).not.toContain('Remove from organization<span class="sr-only">: Amina</span>');
    expect(canRemoveMember(you, [admin, agent])).toBe(false);
    expect(canRemoveMember({ ...other, roles: [admin, agent] }, [agent])).toBe(false);
    expect(canRemoveMember({ ...other, roles: [] }, [])).toBe(true);
  });

  it('says when an invitation has expired', () => {
    state.query = team({ invitations: [{ ...invitation, expired: true }] });
    expect(view()).toContain('expired');
  });

  it('never offers a change to your own roles or to a role you cannot give', () => {
    expect(rolesToGive(you, [admin, agent])).toEqual([]);
    expect(rolesToGive(other, [admin, agent])).toEqual([admin]);
    expect(canTakeRole(you, admin, [admin])).toBe(false);
    expect(canTakeRole(other, agent, [agent])).toBe(true);
    expect(canTakeRole(other, agent, [admin])).toBe(false);
  });
});

describe('answering an organization invitation', () => {
  it('names the organization, the role and the sign-out before joining', () => {
    const html = renderToStaticMarkup(
      <JoinDetails details={{ organization: { name: 'Noor Travel' }, role: { label: 'Agent' }, expiresAt: '2026-12-27T00:00:00Z' }} onAccept={() => {}} onDecline={() => {}} />,
    );
    expect(html).toContain('Join Noor Travel');
    expect(html).toContain('Agent');
    expect(html).toContain('signed out on every device');
  });

  it('explains every refusal', () => {
    for (const code of ['INVITATION_INVALID', 'EMAIL_NOT_VERIFIED', 'INVITATION_EMAIL_MISMATCH', 'ALREADY_IN_ORGANIZATION', 'ALREADY_A_MEMBER']) {
      expect(joinProblem(code, undefined).title).not.toBe(joinProblem(undefined, undefined).title);
    }
    expect(joinProblem('INVITATION_EMAIL_MISMATCH', undefined).action).toBe('switch-account');
  });

  it('strips the link’s token from the address bar and signs in again after joining', () => {
    const source = readFileSync(new URL('../components/team/join-organization.tsx', import.meta.url), 'utf8');
    expect(source).toContain("window.history.replaceState(null, '', window.location.pathname)");
    expect(source).toContain("endLocalSession('organization-joined')");
    expect(signInNotice('organization-joined')?.title).toBe('You joined the organization');
  });
});

describe('who reaches the pages', () => {
  const account = (over = {}) => ({ permissions: ['core:user:read'], tenantType: 'TRAVEL_AGENCY', tenantSlug: 'noor', tenantStatus: 'ACTIVE', dashboardType: 'operator', ...over }) as any;
  const links = (user: any) => navigationFor(user).flatMap((s) => s.items).map((i) => i.href);

  it('offers Team to organization members who may read users, and not to travelers', () => {
    expect(links(account())).toContain('/team');
    expect(links(account({ permissions: [] }))).not.toContain('/team');
    expect(canOpenRoute(account({ tenantSlug: 'umrah-connect-travelers' }), '/team')).toBe(false);
  });

  it('opens the invitation page for a traveler account', () => {
    expect(canOpenRoute(account({ permissions: [], tenantSlug: 'umrah-connect-travelers' }), '/join-organization')).toBe(true);
  });
});
