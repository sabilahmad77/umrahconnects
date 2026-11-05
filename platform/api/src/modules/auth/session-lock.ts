import type { Prisma } from '@prisma/client';

/**
 * Every refresh and every revocation of a user's tokens takes this first. A waiting
 * update cannot see a successor another transaction has not committed, so without it a
 * revocation could miss the token a refresh in progress was about to add.
 */
export async function lockUserSessions(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sessions:${userId}`}, 0))`;
}
