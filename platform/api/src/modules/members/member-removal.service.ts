import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import type { Principal } from '../auth/principal';
import { lockOrganizationMembers, lockUserSessions, retireOAuthCodes } from '../auth/session-lock';
import type { RequestContext } from '../pilgrims/account-links/pilgrim-account-links.service';
import { RbacService } from '../rbac/rbac.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MediaRegistryService } from '../storage/media-registry.service';
import { MembersService } from './members.service';

/**
 * Removing a member from an organization. The person keeps their account and becomes a
 * traveler again, as before they joined; everything recorded in the organization stays there,
 * under their name. What followed the person instead of the organization (offers, open
 * assignments, group memberships, images on the organization's records) is handed over or ended,
 * because it would otherwise leave with them.
 */
@Injectable()
export class MemberRemovalService {
  private readonly logger = new Logger(MemberRemovalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly members: MembersService,
    private readonly rbac: RbacService,
    private readonly auth: AuthService,
    private readonly media: MediaRegistryService,
    private readonly notifications: NotificationsService,
  ) {}

  async remove(actor: Principal, userId: string, ctx: RequestContext = {}) {
    await this.members.assertManager(actor);
    if (userId === actor.sub) throw new BadRequestException('You cannot remove yourself from your organization');
    const { tenantId } = actor;
    const communityId = await this.auth.communityTenantId();
    const travelerRoleId = await this.rbac.systemRoleId('PILGRIM');

    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockOrganizationMembers(tx, tenantId);
      // Read under the lock: the actor may have been removed, or lost the role, while waiting.
      if (!(await tx.user.count({ where: { id: actor.sub, tenantId, deletedAt: null } })) || !(await this.members.isManager(actor))) {
        throw new ForbiddenException('Only an administrator of your organization can manage its members');
      }
      const member = await tx.user.findFirst({
        where: { id: userId, tenantId, deletedAt: null },
        select: { email: true, emailVerifiedAt: true, phone: true, userRoles: { select: { roleId: true } } },
      });
      if (!member) throw new NotFoundException('User not found in your organization');
      await this.rbac.assertAnotherAdministrator(tx, tenantId, userId);
      // Removing someone takes their roles away, so the same limit applies as for each role.
      for (const { roleId } of member.userRoles) await this.rbac.assertCallerCovers(actor, roleId);

      await lockUserSessions(tx, userId);
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await retireOAuthCodes(tx, userId);
      const detached = await this.detachedContacts(tx, communityId, member);
      await tx.user.update({
        where: { id: userId },
        data: { tenantId: communityId, sessionsRevokedAt: AuthService.revocationInstant(), ...detached },
      });
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.userRole.create({ data: { userId, roleId: travelerRoleId, grantedBy: actor.sub } });

      return { ...(await this.handOver(tx, actor, userId)), emailDetached: 'email' in detached };
    });

    const images = await this.handOverImages(actor, userId);
    await this.members.record(actor, 'DELETE', 'organization_member', userId, { event: 'MEMBER_REMOVED', ...outcome, ...images }, ctx);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    await this.notifications.notifyUser(userId, {
      actorUserId: actor.sub, type: 'SYSTEM', title: `You are no longer a member of ${tenant?.name ?? 'your organization'}`,
      body: 'Its administrator removed you. Your own account stays open as a traveler account.', link: '/dashboard',
    });
    return { userId, removed: true };
  }

  /**
   * The traveler organization allows an email address and a phone number once, and someone may
   * have registered there with the same one meanwhile. An email address goes to the account that
   * confirmed it: anyone can sign up with an address they do not own. When both confirmed it, or
   * for a phone number, the account already there keeps it, because a removal must never fail
   * for an account elsewhere. Other sign-in methods of this account go on working.
   */
  private async detachedContacts(
    tx: Prisma.TransactionClient,
    communityId: string,
    member: { email: string | null; emailVerifiedAt: Date | null; phone: string | null },
  ) {
    const taken = (where: Prisma.UserWhereInput) => tx.user.count({ where: { ...where, tenantId: communityId } });
    const sameEmail: Prisma.UserWhereInput = { email: { equals: member.email ?? '', mode: 'insensitive' } };
    if (member.email && member.emailVerifiedAt) {
      const unconfirmed = await tx.user.findMany({ where: { ...sameEmail, tenantId: communityId, emailVerifiedAt: null }, select: { id: true } });
      for (const { id } of unconfirmed) {
        // Nothing changes if that account confirmed the address since the read above.
        const { count } = await tx.user.updateMany({ where: { id, emailVerifiedAt: null }, data: { email: null } });
        // Its confirmation and reset links were sent to an address that is no longer its own.
        if (count) await tx.otpCode.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: new Date() } });
      }
    }
    return {
      ...(member.email && (await taken(sameEmail)) ? { email: null, emailVerifiedAt: null } : {}),
      ...(member.phone && (await taken({ phone: member.phone })) ? { phone: null } : {}),
    };
  }

  private async handOver(tx: Prisma.TransactionClient, actor: Principal, userId: string) {
    const { tenantId } = actor;
    const invitations = await tx.organizationInvitation.deleteMany({ where: { tenantId, invitedBy: userId } });

    // Offers name a person, and a booking made from one goes to that person's organization.
    // Accepting and converting an offer lock its request, so wait for those first.
    await tx.$queryRaw`
      SELECT id FROM marketplace.marketplace_requests
       WHERE id IN (SELECT request_id FROM marketplace.request_offers WHERE provider_id = ${userId}::uuid) ORDER BY id FOR UPDATE`;
    const offers = await tx.requestOffer.updateMany({ where: { providerId: userId }, data: { providerId: actor.sub } });

    const tickets = await tx.visaServiceRequest.updateMany({
      where: { tenantId, assigneeId: userId, status: { notIn: ['RESOLVED', 'CLOSED'] } },
      data: { assigneeId: null, assigneeName: null },
    });

    // Membership alone opens a group's discussion, whatever the organization.
    const groups = await tx.groupMember.findMany({
      where: { userId, group: { tenantId } },
      select: { id: true, groupId: true, role: true },
    });
    await tx.groupMember.deleteMany({ where: { id: { in: groups.map((g) => g.id) } } });
    await tx.tripGroup.updateMany({
      where: { id: { in: groups.filter((g) => g.role !== 'OWNER').map((g) => g.groupId) }, enrolledCount: { gt: 0 } },
      data: { enrolledCount: { decrement: 1 } },
    });
    const groupsHandedOver = await this.handOverGroups(tx, actor, groups.filter((g) => g.role === 'OWNER').map((g) => g.groupId));
    await tx.groupInvite.updateMany({
      where: { inviteeUserId: userId, status: 'PENDING', group: { tenantId } },
      data: { status: 'REVOKED', respondedAt: new Date() },
    });
    // The public profile no longer speaks for an organization, nor carries its verified badge.
    await tx.socialAccount.updateMany({ where: { userId }, data: { type: 'PILGRIM', isVerified: false } });
    // The inbox quotes the organization's customers and bookings.
    await tx.notification.deleteMany({ where: { recipientId: userId } });

    return { invitationsWithdrawn: invitations.count, offersHandedOver: offers.count, ticketsUnassigned: tickets.count, groupsLeft: groups.length, groupsHandedOver };
  }

  /**
   * Only an owner can name another owner, so a group whose last owner is removed goes to the
   * administrator who removes them. The owner is not counted among the enrolled.
   */
  private async handOverGroups(tx: Prisma.TransactionClient, actor: Principal, groupIds: string[]) {
    let handedOver = 0;
    for (const groupId of groupIds) {
      if (await tx.groupMember.count({ where: { groupId, role: 'OWNER', status: 'ACTIVE' } })) continue;
      const current = await tx.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: actor.sub } }, select: { id: true } });
      await tx.groupMember.upsert({
        where: { groupId_userId: { groupId, userId: actor.sub } },
        create: { groupId, userId: actor.sub, role: 'OWNER', status: 'ACTIVE' },
        update: { role: 'OWNER', status: 'ACTIVE' },
      });
      if (current) {
        await tx.tripGroup.updateMany({ where: { id: groupId, enrolledCount: { gt: 0 } }, data: { enrolledCount: { decrement: 1 } } });
      }
      handedOver++;
    }
    return handedOver;
  }

  /**
   * Images shown on the organization's own records change owner, so the person cannot delete
   * them and deleting the account later leaves them in place. The removal is already done; a
   * failure here is counted and logged.
   */
  private async handOverImages(actor: Principal, userId: string) {
    const out = { imagesHandedOver: 0, imagesFailed: 0 };
    const images = await this.prisma.mediaObject.findMany({
      where: { ownerUserId: userId, tenantId: actor.tenantId, deletedAt: null },
      select: { id: true, url: true },
    });
    for (const image of images) {
      try {
        if (!(await this.media.organizationReferencesTo(image.url)).length) continue;
        await this.prisma.mediaObject.update({ where: { id: image.id }, data: { ownerUserId: actor.sub } });
        out.imagesHandedOver++;
      } catch (error) {
        out.imagesFailed++;
        this.logger.warn(`Member removal: image ${image.id} not handed over: ${(error as Error).message}`);
      }
    }
    return out;
  }
}
