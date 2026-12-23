import type { Prisma } from '@prisma/client';

/** One-time codes of a Google flow in progress: the sign-in ticket and the account-link intent. */
export const OAUTH_PURPOSE = { TICKET: 'oauth_ticket', LINK: 'oauth_link_intent' } as const;

/**
 * Every refresh and every revocation of a user's tokens takes this first. A waiting
 * update cannot see a successor another transaction has not committed, so without it a
 * revocation could miss the token a refresh in progress was about to add.
 */
export async function lockUserSessions(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sessions:${userId}`}, 0))`;
}

/**
 * Taken by every change to who belongs to an organization or administers it. Two people
 * leaving, or removing each other, must not each count the other as the one who stays.
 * Take it before `lockUserSessions`.
 */
export async function lockOrganizationMembers(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, tenantId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`org-members:${tenantId}`}, 0))`;
}

/**
 * Retires the Google codes issued before a revocation. Signing out everywhere must also stop
 * a ticket that was not exchanged yet, and a link intent that would add a sign-in method.
 */
export async function retireOAuthCodes(tx: Pick<Prisma.TransactionClient, 'otpCode'>, userId: string) {
  await tx.otpCode.updateMany({
    where: { userId, purpose: { in: Object.values(OAUTH_PURPOSE) }, usedAt: null },
    data: { usedAt: new Date() },
  });
}
