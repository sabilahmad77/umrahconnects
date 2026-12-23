'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

/**
 * The people of the caller's organization, their roles, and invitations to join.
 * Every rule is enforced by the API; `canManage` and `roles` say what to offer.
 * An invitation token is only ever sent in a request body.
 */

export interface MemberRole {
  id: string;
  name: string;
  label: string;
}

export interface OrganizationMember {
  id: string;
  name: string;
  email: string | null;
  status: string;
  isYou: boolean;
  isAdministrator: boolean;
  roles: MemberRole[];
}

export interface MemberInvitation {
  id: string;
  email: string;
  role: MemberRole;
  lastSentAt: string;
  expiresAt: string;
  expired: boolean;
}

export interface OrganizationMembers {
  canManage: boolean;
  /** Name of the administrator role for this type of organization. */
  administratorRole: string;
  members: OrganizationMember[];
  /** Roles the caller may give. */
  roles: MemberRole[];
  invitations: MemberInvitation[];
}

export interface MemberInvitationPreview {
  organization: { name: string };
  role: { label: string };
  expiresAt: string;
}

const MEMBERS_KEY = ['organization', 'members'] as const;

export function useOrganizationMembers() {
  return useQuery({
    queryKey: MEMBERS_KEY,
    queryFn: async () => (await apiClient.get('/organization/members')).data.data as OrganizationMembers,
  });
}

function useMembersMutation<T>(run: (input: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => qc.invalidateQueries({ queryKey: MEMBERS_KEY }) });
}

/** Also resends: the same address again gets a new link, and the old one stops working. */
export function useInviteMember() {
  return useMembersMutation((body: { email: string; roleId: string }) => apiClient.post('/organization/members/invitations', body));
}

export function useWithdrawMemberInvitation() {
  return useMembersMutation((id: string) => apiClient.delete(`/organization/members/invitations/${id}`));
}

export function useGiveMemberRole() {
  return useMembersMutation(({ userId, roleId }: { userId: string; roleId: string }) =>
    apiClient.post(`/organization/members/${userId}/roles`, { roleId }),
  );
}

export function useTakeMemberRole() {
  return useMembersMutation(({ userId, roleId }: { userId: string; roleId: string }) =>
    apiClient.delete(`/organization/members/${userId}/roles/${roleId}`),
  );
}

export function useRemoveMember() {
  return useMembersMutation((userId: string) => apiClient.delete(`/organization/members/${userId}`));
}

export function usePreviewMemberInvitation() {
  return useMutation({
    mutationFn: async (token: string) =>
      (await apiClient.post('/organization-invitations/preview', { token })).data.data as MemberInvitationPreview,
  });
}

export function useAnswerMemberInvitation() {
  return useMutation({
    mutationFn: async ({ action, token }: { action: 'accept' | 'decline'; token: string }) =>
      (await apiClient.post(`/organization-invitations/${action}`, { token })).data.data,
  });
}
