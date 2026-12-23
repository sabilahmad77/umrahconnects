import { Prisma, type RequestServiceType } from '@prisma/client';
import { CONVERTED, withdrawOffers } from './organization-closure';

/**
 * What a deleted account leaves behind that somebody else would still act on: offers, visa
 * tickets and invitations made for an organization, and the person's own marketplace requests.
 * The same things change hands when a member is removed (MemberRemovalService).
 */
type Tx = Prisma.TransactionClient;

/** Closed tickets keep who handled them, without the name. */
const TICKET_DONE = { in: ['RESOLVED' as const, 'CLOSED' as const] };

/**
 * Accepting, converting and making an offer all lock its request. Taken once for everything
 * this account touches, in one order, so two accounts closing together cannot block each other.
 */
export async function lockRequestsOf(tx: Tx, userId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM marketplace.marketplace_requests
     WHERE traveler_id = ${userId}::uuid
        OR id IN (SELECT request_id FROM marketplace.request_offers WHERE provider_id = ${userId}::uuid)
     ORDER BY id FOR UPDATE`;
}

/**
 * The person's work in an organization that goes on without them. Offers go to `successorId`,
 * an administrator who stays; with nobody to answer for them they are withdrawn instead.
 */
export async function handOverWork(
  tx: Tx,
  member: { userId: string; tenantId: string; successorId?: string; deletedName: string },
  now: Date,
) {
  const { userId, tenantId, successorId } = member;
  const offersHandedOver = successorId
    ? (await tx.requestOffer.updateMany({ where: { providerId: userId }, data: { providerId: successorId } })).count
    : 0;
  const offersWithdrawn = successorId ? 0 : await withdrawOffers(tx, [userId], now);

  const mine = { tenantId, assigneeId: userId };
  await tx.visaServiceRequest.updateMany({ where: { ...mine, status: TICKET_DONE }, data: { assigneeName: member.deletedName } });
  const tickets = await tx.visaServiceRequest.updateMany({
    where: { ...mine, status: { notIn: TICKET_DONE.in } },
    data: { assigneeId: null, assigneeName: null },
  });
  // An invitation is worth what its sender could give, so these can no longer be accepted.
  const invitations = await tx.organizationInvitation.deleteMany({ where: { tenantId, invitedBy: userId } });
  return { offersHandedOver, offersWithdrawn, ticketsUnassigned: tickets.count, invitationsWithdrawn: invitations.count };
}

/**
 * The person's own requests. Whatever has not become a booking is closed, with its offers
 * declined: nobody is left to accept or to travel. The free text goes from all of them; the
 * type, dates and prices stay, because providers see them in their offer history.
 */
export async function closeOwnRequests(tx: Tx, userId: string, now: Date): Promise<number> {
  const requests = await tx.marketplaceRequest.findMany({
    where: { travelerId: userId },
    select: { id: true, title: true, serviceType: true, status: true, requirements: true },
  });
  let closed = 0;
  for (const r of requests) {
    const conversion = (r.requirements as Prisma.JsonObject | null)?.[CONVERTED];
    const ends = !conversion && ['OPEN', 'IN_NEGOTIATION', 'FULFILLED'].includes(r.status);
    const title = neutralTitle(r.serviceType);
    if (ends) {
      closed++;
      await tx.requestOffer.updateMany({
        where: { requestId: r.id, status: { in: ['PENDING', 'ACCEPTED'] } },
        data: { status: 'REJECTED', respondedAt: now },
      });
    }
    // An offer sent without a title of its own was named after the request.
    await tx.requestOffer.updateMany({ where: { requestId: r.id, title: `Offer for ${r.title}` }, data: { title: `Offer for ${title}` } });
    await tx.marketplaceRequest.update({
      where: { id: r.id },
      data: {
        title,
        description: null,
        requirements: conversion ? { [CONVERTED]: conversion } : {},
        ...(ends ? { status: 'CLOSED', acceptedOfferId: null } : {}),
      },
    });
  }
  return closed;
}

const neutralTitle = (type: RequestServiceType) => `${type.charAt(0)}${type.slice(1).toLowerCase()} request`;
