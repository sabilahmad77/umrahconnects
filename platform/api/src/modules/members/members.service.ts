import { ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { formatInZone } from '../auth/auth-emails';
import { EMAIL_FOOTER, bilingual } from '../mail/email-content';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { Principal } from '../auth/principal';
import { ORG_ADMIN_ROLE_BY_TENANT_TYPE, RoleCode, SYSTEM_ROLES } from '../rbac/catalog';
import { RbacService } from '../rbac/rbac.service';
import {
  INVITATION_TTL_MS,
  RESEND_COOLDOWN_MS,
  displayName,
  hashInvitationToken,
  newInvitationToken,
  normalizeEmail,
} from '../pilgrims/account-links/link-rules';
import type { RequestContext } from '../pilgrims/account-links/pilgrim-account-links.service';
import type { InviteMemberDto } from './members.dto';

type Actor = { sub: string; tenantId: string };
const MAX_MEMBERS = 500;
const MAX_WAITING_INVITATIONS = 50;

/** What people read instead of a role code; custom roles already have a name of their own. */
export const roleLabel = (name: string) => SYSTEM_ROLES[name as RoleCode]?.displayName ?? name;

const ROLE_LABELS_AR: Partial<Record<string, string>> = {
  OPERATOR_ADMIN: 'مدير المؤسسة',
  OPERATOR_STAFF: 'موظف',
  HOTEL_MANAGER: 'مدير الفنادق',
  TRANSPORT_MANAGER: 'مدير النقل',
  VISA_OFFICER: 'مسؤول التأشيرات',
  FINANCE_MANAGER: 'مدير المالية',
} satisfies Partial<Record<RoleCode, string>>;

/**
 * An organization's team: who is in it, inviting people by email, and giving or taking roles.
 * A person joins only by accepting (InvitationAnswersService). Nobody can give or take a role
 * with a capability they do not hold themselves (RbacService), and nobody can remove their own
 * roles, so the administrator making a change always remains one.
 */
@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  async administratorRole(tenantId: string): Promise<RoleCode | undefined> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { type: true } });
    return ORG_ADMIN_ROLE_BY_TENANT_TYPE[tenant?.type ?? ''];
  }

  /** The organization's administrator, or anyone given `core:role:manage`. */
  async isManager(actor: Actor): Promise<boolean> {
    if ((await this.rbac.getUserPermissions(actor.sub, actor.tenantId)).includes('core:role:manage')) return true;
    const administrator = await this.administratorRole(actor.tenantId);
    if (!administrator) return false;
    const held = await this.prisma.userRole.count({
      where: {
        userId: actor.sub,
        user: { tenantId: actor.tenantId, deletedAt: null },
        role: { tenantId: null, name: administrator },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    return held > 0;
  }

  async assertManager(actor: Actor) {
    if (!(await this.isManager(actor))) throw new ForbiddenException('Only an administrator of your organization can manage its members');
  }

  /** The role may be used in this organization and is no wider than what the actor holds. */
  async assertCanGrant(actor: Actor, roleId: string) {
    const roles = await this.rbac.assignableRoles(actor.tenantId);
    if (!roles.some((r) => r.id === roleId)) throw new ForbiddenException('This role cannot be granted in your organization');
    await this.rbac.assertCallerCovers(actor, roleId);
  }

  private async grantableRoles(actor: Actor) {
    const roles = await this.rbac.assignableRoles(actor.tenantId);
    const allowed = await Promise.all(
      roles.map((r) =>
        this.rbac.assertCallerCovers(actor, r.id).then(
          () => true,
          (error) => {
            if (error instanceof ForbiddenException) return false;
            throw error;
          },
        ),
      ),
    );
    return roles.filter((_, i) => allowed[i]).map((r) => ({ id: r.id, name: r.name, label: roleLabel(r.name) }));
  }

  async record(actor: Principal, action: 'CREATE' | 'DELETE' | 'PERMISSION_CHANGE', resource: string, resourceId: string, metadata: Record<string, unknown>, ctx: RequestContext) {
    await this.audit.log({
      tenantId: actor.tenantId,
      actorId: actor.sub,
      actorEmail: actor.email ?? undefined,
      action,
      namespace: 'core',
      resource,
      resourceId,
      metadata,
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
  }

  async list(actor: Principal) {
    const now = new Date();
    const [administratorRole, canManage, users] = await Promise.all([
      this.administratorRole(actor.tenantId),
      this.isManager(actor),
      this.prisma.user.findMany({
        where: { tenantId: actor.tenantId, deletedAt: null },
        select: {
          id: true, firstName: true, lastName: true, email: true, status: true,
          userRoles: {
            where: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            select: { role: { select: { id: true, name: true } } },
          },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_MEMBERS,
      }),
    ]);
    const invitations = canManage
      ? await this.prisma.organizationInvitation.findMany({
          where: { tenantId: actor.tenantId },
          include: { role: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    return {
      canManage,
      administratorRole: administratorRole ?? null,
      members: users.map((u) => ({
        id: u.id,
        name: displayName(u.firstName, u.lastName, 'Member'),
        email: u.email,
        status: u.status,
        isYou: u.id === actor.sub,
        isAdministrator: u.userRoles.some((r) => r.role.name === administratorRole),
        roles: u.userRoles.map((r) => ({ id: r.role.id, name: r.role.name, label: roleLabel(r.role.name) })),
      })),
      roles: canManage ? await this.grantableRoles(actor) : [],
      invitations: invitations.map((i) => this.presentInvitation(i, now)),
    };
  }

  private presentInvitation(i: { id: string; invitedEmail: string; lastSentAt: Date; expiresAt: Date; role: { id: string; name: string } }, now = new Date()) {
    return {
      id: i.id,
      email: i.invitedEmail,
      role: { id: i.role.id, name: i.role.name, label: roleLabel(i.role.name) },
      lastSentAt: i.lastSentAt,
      expiresAt: i.expiresAt,
      expired: i.expiresAt.getTime() <= now.getTime(),
    };
  }

  async invite(actor: Principal, dto: InviteMemberDto, ctx: RequestContext = {}) {
    const { tenantId } = actor;
    await this.assertManager(actor);
    await this.assertCanGrant(actor, dto.roleId);
    // Do not create an invitation nobody can receive (same rule as password reset, D-013).
    if (!this.mail.canDeliver) throw new ServiceUnavailableException('Invitation email is temporarily unavailable. Try again later.');

    const invitedEmail = normalizeEmail(dto.email);
    const member = await this.prisma.user.count({ where: { tenantId, deletedAt: null, email: { equals: invitedEmail, mode: 'insensitive' } } });
    if (member) throw new ConflictException({ code: 'ALREADY_A_MEMBER', message: 'This person is already a member of your organization. Change their role instead.' });

    const now = new Date();
    const waiting = await this.prisma.organizationInvitation.findMany({ where: { tenantId }, select: { invitedEmail: true, lastSentAt: true, expiresAt: true } });
    const existing = waiting.find((i) => i.invitedEmail === invitedEmail);
    if (existing && now.getTime() - existing.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
      throw new HttpException({ code: 'INVITATION_JUST_SENT', message: 'An invitation was sent to this address less than a minute ago. Wait a moment, then try again.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!existing && waiting.filter((i) => i.expiresAt > now).length >= MAX_WAITING_INVITATIONS) {
      throw new ConflictException({ code: 'TOO_MANY_INVITATIONS', message: 'Too many invitations are waiting for an answer. Withdraw some first.' });
    }

    const token = newInvitationToken();
    const data = {
      roleId: dto.roleId, tokenHash: hashInvitationToken(token), invitedBy: actor.sub, lastSentAt: now,
      expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
    };
    // One row per address: inviting again replaces the role and the link, so an old email stops working.
    const invitation = await this.prisma.organizationInvitation.upsert({
      where: { tenantId_invitedEmail: { tenantId, invitedEmail } },
      create: { tenantId, invitedEmail, ...data },
      update: data,
      include: { role: { select: { id: true, name: true } }, tenant: { select: { name: true } } },
    });
    try {
      const url = `${(this.config.get<string>('WEB_URL') ?? 'http://localhost:3000').replace(/\/+$/, '')}/join-organization?token=${encodeURIComponent(token)}`;
      const result = await this.mail.send({ to: invitedEmail, ...invitationMail(invitation.tenant.name, invitation.role.name, url, invitation.expiresAt) });
      if (!result.delivered) throw new Error(`mail driver ${result.driver} did not deliver`);
    } catch (error) {
      this.logger.warn(`Organization invitation ${invitation.id} not sent: ${(error as Error).message}`);
      await this.prisma.organizationInvitation.deleteMany({ where: { id: invitation.id, tenantId, tokenHash: data.tokenHash } });
      throw new ServiceUnavailableException('The invitation email could not be sent, so nobody was invited. Try again later.');
    }
    await this.record(actor, 'CREATE', 'organization_invitation', invitation.id, { event: existing ? 'INVITATION_RESENT' : 'INVITED', role: invitation.role.name }, ctx);
    return this.presentInvitation(invitation);
  }

  async withdraw(actor: Principal, id: string, ctx: RequestContext = {}) {
    await this.assertManager(actor);
    const { count } = await this.prisma.organizationInvitation.deleteMany({ where: { id, tenantId: actor.tenantId } });
    if (!count) throw new NotFoundException('Invitation not found. It may have been answered already.');
    await this.record(actor, 'DELETE', 'organization_invitation', id, { event: 'INVITATION_WITHDRAWN' }, ctx);
    return { id, withdrawn: true };
  }

  async setRole(actor: Principal, userId: string, roleId: string, granted: boolean, ctx: RequestContext = {}) {
    await this.assertManager(actor);
    if (granted) await this.rbac.assignRoleInTenant(actor, userId, roleId);
    else await this.rbac.revokeRoleInTenant(actor, userId, roleId);
    await this.record(actor, 'PERMISSION_CHANGE', 'user_role', userId, { event: granted ? 'ROLE_GRANTED' : 'ROLE_REVOKED', roleId }, ctx);
    const role = await this.prisma.role.findUnique({ where: { id: roleId }, select: { name: true } });
    if (role) await this.notifications.notifyUser(userId, roleNotice(role.name, granted, actor.sub));
    return { userId, roleId, granted };
  }
}

/** What a person hears when their access in an organization changes. */
export function roleNotice(roleName: string, granted: boolean, actorUserId?: string) {
  return {
    actorUserId, type: 'SYSTEM', title: 'Your access changed', link: '/settings',
    body: granted ? `You now have the role ${roleLabel(roleName)}.` : `You no longer have the role ${roleLabel(roleName)}.`,
  };
}

/** The invited person may have no account, so their language is not known: both are sent. */
export function invitationMail(organization: string, roleName: string, link: string, expiresAt: Date) {
  const role = roleLabel(roleName);
  return bilingual(
    {
      subject: `${organization} invited you to join its team on Umrah Connect`,
      text:
        `Assalamu alaikum,\n\n` +
        `${organization} has invited you to join its team on Umrah Connect as ${role}.\n\n` +
        `Open this link and sign in with the Umrah Connect account that uses this email address, or create one first. ` +
        `The address must be verified on your account. The link works once and expires on ${formatInZone(expiresAt, 'en', null)}:\n` +
        `${link}\n\n` +
        `If you were not expecting this invitation, ignore this email. Nothing changes unless you accept.\n` +
        EMAIL_FOOTER.en,
    },
    {
      subject: `دعوة للانضمام إلى فريق ${organization}`,
      text:
        `السلام عليكم،\n\n` +
        `دعتك ${organization} للانضمام إلى فريقها على Umrah Connect بدور: ${ROLE_LABELS_AR[roleName] ?? role}.\n\n` +
        `افتح هذا الرابط وسجّل الدخول بحساب Umrah Connect المرتبط بعنوان البريد هذا، أو أنشئ حسابًا أولًا. ` +
        `يجب أن يكون العنوان مؤكدًا في حسابك. يُستخدم الرابط مرة واحدة وينتهي في ${formatInZone(expiresAt, 'ar', null)}:\n` +
        `${link}\n\n` +
        `إذا لم تكن تتوقع هذه الدعوة، فتجاهل هذه الرسالة. لن يتغير شيء ما لم تقبلها.\n` +
        EMAIL_FOOTER.ar,
    },
  );
}
