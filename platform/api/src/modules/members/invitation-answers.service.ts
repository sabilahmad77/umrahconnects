import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemScoped } from '../../prisma/db-context';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import type { Principal } from '../auth/principal';
import { lockOrganizationMembers, lockUserSessions } from '../auth/session-lock';
import { NotificationsService } from '../notifications/notifications.service';
import { COMMUNITY_TENANT_SLUG, ROLE_CODES } from '../rbac/catalog';
import { hashInvitationToken, isWellFormedInvitationToken, normalizeEmail } from '../pilgrims/account-links/link-rules';
import type { RequestContext } from '../pilgrims/account-links/pilgrim-account-links.service';
import { MembersService, roleLabel } from './members.service';

/** One answer for every unusable link, so whoever holds one learns nothing about why. */
const invalidInvitation = () =>
  new NotFoundException({
    code: 'INVITATION_INVALID',
    message: 'This invitation link is not valid. It may have expired, been used already or been withdrawn. Ask the organization to send a new one.',
  });

/**
 * Answering an invitation to join an organization. Only a signed-in traveler account whose
 * VERIFIED email is the invited address can preview or answer it, and the organization and
 * role come from the invitation row, never from the request. Joining moves the account the
 * same way founding an organization does (OnboardingService).
 */
@Injectable()
export class InvitationAnswersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly members: MembersService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private async resolve(principal: Principal, token: unknown) {
    if (!isWellFormedInvitationToken(token)) throw invalidInvitation();
    const invitation = await this.prisma.organizationInvitation.findUnique({
      where: { tokenHash: hashInvitationToken(token) },
      include: { tenant: { select: { name: true, status: true, deletedAt: true } }, role: { select: { id: true, name: true } } },
    });
    if (!invitation || invitation.expiresAt.getTime() <= Date.now()) throw invalidInvitation();
    if (invitation.tenant.deletedAt || invitation.tenant.status !== 'ACTIVE') throw invalidInvitation();
    // The invitation is worth what its sender could give today: it ends with their own access.
    const sender = { sub: invitation.invitedBy, tenantId: invitation.tenantId };
    if (!(await this.members.isManager(sender))) throw invalidInvitation();
    await this.members.assertCanGrant(sender, invitation.roleId).catch((error) => {
      throw error instanceof ForbiddenException ? invalidInvitation() : error;
    });

    const account = await this.prisma.user.findUnique({
      where: { id: principal.sub },
      select: { email: true, emailVerifiedAt: true, tenantId: true, tenant: { select: { slug: true } } },
    });
    if (!account || normalizeEmail(account.email) !== invitation.invitedEmail) {
      throw new ForbiddenException({
        code: 'INVITATION_EMAIL_MISMATCH',
        message: 'This invitation was sent to a different email address. Sign in with the account that uses the address it was sent to.',
      });
    }
    if (!account.emailVerifiedAt) {
      throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verify your email address first, then open the invitation link again.' });
    }
    if (account.tenant.slug !== COMMUNITY_TENANT_SLUG) {
      throw new ForbiddenException({ code: 'ALREADY_IN_ORGANIZATION', message: 'Your account already belongs to an organization, so it cannot join another one.' });
    }
    return { invitation, communityId: account.tenantId };
  }

  private async nameOf(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } }).catch(() => null);
    return `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'The invited person';
  }

  private async record(principal: Principal, invitation: { id: string; tenantId: string; role: { name: string } }, action: 'UPDATE' | 'PERMISSION_CHANGE', event: string, ctx: RequestContext) {
    // Logged against the inviting organization, so its audit trail shows the answer.
    await this.audit.log({
      tenantId: invitation.tenantId, actorId: principal.sub, actorEmail: principal.email ?? undefined, action,
      namespace: 'core', resource: 'organization_invitation', resourceId: invitation.id,
      metadata: { event, role: invitation.role.name },
      ipAddress: ctx.ip, userAgent: ctx.userAgent, requestId: ctx.requestId,
    });
  }

  @SystemScoped('organizations.invitations')
  async preview(principal: Principal, token: unknown) {
    const { invitation } = await this.resolve(principal, token);
    return { organization: { name: invitation.tenant.name }, role: { label: roleLabel(invitation.role.name) }, expiresAt: invitation.expiresAt };
  }

  @SystemScoped('organizations.invitations')
  async accept(principal: Principal, token: unknown, ctx: RequestContext = {}) {
    const { invitation, communityId } = await this.resolve(principal, token);
    const userId = principal.sub;
    await this.prisma
      .$transaction(async (tx) => {
        await lockOrganizationMembers(tx, invitation.tenantId);
        await lockUserSessions(tx, userId);
        // The sender may have left since the check above; their invitations end with them.
        if (!(await tx.user.count({ where: { id: invitation.invitedBy, tenantId: invitation.tenantId, deletedAt: null } }))) throw invalidInvitation();
        // Single use: only the request that removes this exact, unexpired link goes on.
        const claimed = await tx.organizationInvitation.deleteMany({
          where: { id: invitation.id, tokenHash: invitation.tokenHash, expiresAt: { gt: new Date() } },
        });
        if (claimed.count !== 1) throw invalidInvitation();
        // Still a traveler: a second invitation answered at the same moment must not move them twice.
        const moved = await tx.user.updateMany({
          where: { id: userId, tenantId: communityId, deletedAt: null },
          data: { tenantId: invitation.tenantId, status: 'ACTIVE' },
        });
        if (moved.count !== 1) throw invalidInvitation();
        // Traveler-only grants are dropped, as when founding an organization.
        await tx.userRole.deleteMany({ where: { userId, role: { OR: [{ tenantId: { not: null } }, { name: { in: ROLE_CODES } }] } } });
        await tx.userRole.create({ data: { userId, roleId: invitation.roleId, grantedBy: invitation.invitedBy } });
      })
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException({
            code: 'ALREADY_A_MEMBER',
            message: 'The organization already has an account with your email address or phone number. Ask its administrator.',
          });
        }
        throw error;
      });
    // Sessions name the old organization, so all of them end: the person signs in again.
    await this.auth.revokeAllSessions(userId);
    await this.record(principal, invitation, 'PERMISSION_CHANGE', 'INVITATION_ACCEPTED', ctx);
    await this.notifications.notifyMember(invitation.tenantId, invitation.invitedBy, 'core:role:manage', {
      actorUserId: userId, type: 'SYSTEM', title: 'Your invitation was accepted',
      body: `${await this.nameOf(userId)} joined ${invitation.tenant.name} as ${roleLabel(invitation.role.name)}.`, link: '/team',
    });
    return { organization: { name: invitation.tenant.name }, role: { label: roleLabel(invitation.role.name) }, sessionsRevoked: true };
  }

  @SystemScoped('organizations.invitations')
  async decline(principal: Principal, token: unknown, ctx: RequestContext = {}) {
    const { invitation } = await this.resolve(principal, token);
    const { count } = await this.prisma.organizationInvitation.deleteMany({ where: { id: invitation.id, tokenHash: invitation.tokenHash } });
    if (count !== 1) throw invalidInvitation();
    await this.record(principal, invitation, 'UPDATE', 'INVITATION_DECLINED', ctx);
    await this.notifications.notifyMember(invitation.tenantId, invitation.invitedBy, 'core:role:manage', {
      actorUserId: principal.sub, type: 'SYSTEM', title: 'Your invitation was declined',
      body: `${await this.nameOf(principal.sub)} did not join ${invitation.tenant.name}.`, link: '/team',
    });
    return { declined: true };
  }
}
