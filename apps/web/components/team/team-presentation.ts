import type { MemberRole, OrganizationMember } from '@/hooks/use-members';

/** Pure rules of the team pages, free of React and network code so they can be unit-tested. */

/** Roles the caller may still add to this member. Nobody changes their own roles. */
export function rolesToGive(member: OrganizationMember, grantable: MemberRole[]): MemberRole[] {
  if (member.isYou) return [];
  const held = new Set(member.roles.map((role) => role.id));
  return grantable.filter((role) => !held.has(role.id));
}

/** A role the caller could not give is not offered for removal either; the API refuses it. */
export function canTakeRole(member: OrganizationMember, role: MemberRole, grantable: MemberRole[]): boolean {
  return !member.isYou && grantable.some((entry) => entry.id === role.id);
}

/** Removing someone takes all their roles away, so every one must be a role the caller could give. */
export function canRemoveMember(member: OrganizationMember, grantable: MemberRole[]): boolean {
  return !member.isYou && member.roles.every((role) => grantable.some((entry) => entry.id === role.id));
}

export type JoinProblem = { title: string; body: string; action?: 'verify-email' | 'switch-account' };

/** Maps the API's error codes to what the invited person can do next. */
export function joinProblem(code: string | undefined, message: string | undefined): JoinProblem {
  switch (code) {
    case 'INVITATION_INVALID':
      return {
        title: 'This invitation link cannot be used',
        body: 'It may have expired, been used already or been withdrawn. Ask the organization to send a new one.',
      };
    case 'EMAIL_NOT_VERIFIED':
      return {
        title: 'Verify your email address first',
        body: 'Confirm your email from the message we sent you. Your invitation is kept here until then.',
        action: 'verify-email',
      };
    case 'INVITATION_EMAIL_MISMATCH':
      return {
        title: 'This invitation is for a different email address',
        body: 'Sign out, then sign in with the account that uses the address the invitation was sent to, and open the link again.',
        action: 'switch-account',
      };
    case 'ALREADY_IN_ORGANIZATION':
      return {
        title: 'Your account already belongs to an organization',
        body: 'An account can belong to one organization. Ask to be invited at a different email address to join this one.',
      };
    case 'ALREADY_A_MEMBER':
      return { title: 'You are already a member', body: 'Your account already belongs to this organization. Nothing was changed.' };
    default:
      return { title: 'Unable to open this invitation', body: message ?? 'Check your connection, then open the link from the email again.' };
  }
}
