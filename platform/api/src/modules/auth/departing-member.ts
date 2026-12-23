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
  const groupsHandedOver = successorId ? await handOverGroups(tx, userId, tenantId, successorId) : 0;
  return { offersHandedOver, offersWithdrawn, ticketsUnassigned: tickets.count, invitationsWithdrawn: invitations.count, groupsHandedOver };
}

/** The groups the person owned. Their other memberships stay with what they wrote. */
async function handOverGroups(tx: Tx, userId: string, tenantId: string, successorId: string): Promise<number> {
  const owned = { userId, role: 'OWNER', group: { tenantId } };
  const groups = await tx.groupMember.findMany({ where: owned, select: { groupId: true }, orderBy: { groupId: 'asc' } });
  await tx.groupMember.deleteMany({ where: owned });
  return giveOwnerlessGroupsTo(tx, successorId, groups.map((g) => g.groupId));
}

/**
 * Only an owner can name another owner, so a trip group left without one goes to `successorId`.
 * Owners are not counted among the enrolled; a member who becomes the owner leaves that count.
 */
export async function giveOwnerlessGroupsTo(tx: Tx, successorId: string, groupIds: string[]): Promise<number> {
  let handedOver = 0;
  for (const groupId of groupIds) {
    if (await tx.groupMember.count({ where: { groupId, role: 'OWNER', status: 'ACTIVE' } })) continue;
    const key = { groupId_userId: { groupId, userId: successorId } };
    const before = await tx.groupMember.findUnique({ where: key, select: { role: true } });
    await tx.groupMember.upsert({
      where: key,
      create: { groupId, userId: successorId, role: 'OWNER', status: 'ACTIVE' },
      update: { role: 'OWNER', status: 'ACTIVE' },
    });
    if (before && before.role !== 'OWNER') {
      await tx.tripGroup.updateMany({ where: { id: groupId, enrolledCount: { gt: 0 } }, data: { enrolledCount: { decrement: 1 } } });
    }
    handedOver++;
  }
  return handedOver;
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
  // What the providers were told names the request in quotes. By now it has its neutral title, and
  // matching the quotes also finds a title from before an edit.
  await tx.$executeRaw`
    UPDATE social.notifications n
       SET body = regexp_replace(n.body, '"[\\s\\S]*"', '"' || r.title || '"')
      FROM marketplace.marketplace_requests r
     WHERE r.traveler_id = ${userId}::uuid
       AND n.data ->> 'requestId' = r.id::text
       AND n.type IN ('REQUEST_OFFER_ACCEPTED', 'REQUEST_OFFER_REJECTED')`;
  return closed;
}

const neutralTitle = (type: RequestServiceType) => `${type.charAt(0)}${type.slice(1).toLowerCase()} request`;

/**
 * Notices this person caused in other people's inboxes start with their name, as it was that day.
 * The pattern replaces whatever name is there, so a name changed since is found too.
 */
export async function forgetNameInNotices(tx: Tx, userId: string, deletedName: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE social.notifications
       SET title = regexp_replace(
             regexp_replace(title,
               '^.* (replied to your comment|commented on your post|liked your post|shared your post|started following you|wants to connect|accepted your connection request)$',
               ${`${deletedName} \\1`}),
             '^New message from .*$', ${`New message from ${deletedName}`}),
           body = CASE
             WHEN type = 'BOOKING_CREATED' THEN regexp_replace(body, '^.*, ([0-9]+ (person|people), )', ${`${deletedName}, \\1`})
             WHEN type = 'SYSTEM' AND title = 'Your invitation was accepted' THEN regexp_replace(body, '^\\S+ joined ', ${`${deletedName} joined `})
             ELSE body
           END
     WHERE actor_id = ${userId}::uuid`;
}
