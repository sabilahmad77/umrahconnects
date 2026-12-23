import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import type { MailMessage } from '../mail/mail.service';
import { MailService } from '../mail/mail.service';
import { WaitingMailService } from '../mail/waiting-mail.service';
import { PreferencesService } from '../preferences/preferences.service';
import { NEW_WORK, NoticeEmail, noticeEmail } from './notice-emails';

export interface NotificationInput {
  tenantId?: string;
  recipientUserId: string;
  actorUserId?: string;
  type: string;
  title: string;
  body?: string;
  link?: string;
  data?: Record<string, unknown>;
  /** Also email it, with this wording. Left out for what can wait until the person looks. */
  email?: NoticeEmail;
  /** News each recipient hears once, however often it is reported, such as `invoice:<id>`. */
  once?: string;
}

/** The same news for the same person always has the same id, so the database refuses a second one. */
const onceId = (news: string, recipientUserId: string) => {
  const h = createHash('sha256').update(`${news}:${recipientUserId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** A notice without its recipient, for the methods that work out who receives it. */
export type Notice = Omit<NotificationInput, 'recipientUserId' | 'tenantId'>;

const activeRole = (role: Prisma.RoleWhereInput): Prisma.UserWhereInput => ({
  userRoles: { some: { role, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } },
});

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private prisma: PrismaService,
    private preferences: PreferencesService,
    private waitingMail: WaitingMailService,
    private mail: MailService,
    private config: ConfigService,
  ) {
    waitingMail.define('NOTICE', (userId, noticeId) => this.composeEmail(userId, noticeId));
    // fire() consults each recipient's in-app preferences, so the settings page
    // may offer the per-category switches (they would do nothing otherwise).
    preferences.markInAppEnforced();
  }

  /** Stores one notice. It can throw: what follows a saved change uses the notify… methods below. */
  async fire(input: NotificationInput) {
    // Don't notify yourself
    if (input.actorUserId === input.recipientUserId) return null;
    // A category the recipient switched off is not stored at all (SYSTEM never mutes).
    if (!(await this.preferences.allowsInApp(input.recipientUserId, input.type))) return null;
    const data: Prisma.NotificationUncheckedCreateInput = {
      tenantId: input.tenantId,
      recipientId: input.recipientUserId,
      actorId: input.actorUserId,
      type: input.type as any,
      title: input.title.slice(0, 200),
      body: input.body,
      link: input.link,
      data: { ...input.data, ...(input.email ? { email: input.email } : {}) } as any,
    };
    let notice: { id: string };
    if (input.once) {
      notice = { id: onceId(input.once, input.recipientUserId) };
      const { count } = await this.prisma.notification.createMany({ data: { ...data, id: notice.id }, skipDuplicates: true });
      if (!count) return null;
    } else {
      notice = await this.prisma.notification.create({ data });
    }
    if (input.email && this.mail.status.configured) await this.waitingMail.add('NOTICE', input.recipientUserId, notice.id);
    return notice;
  }

  /** The email of a notice, or null when it is no longer wanted: read or removed meanwhile, or no confirmed address. */
  private async composeEmail(userId: string, noticeId: string): Promise<MailMessage | null> {
    const notice = await this.prisma.notification.findFirst({ where: { id: noticeId, recipientId: userId, readAt: null } });
    const data = (notice?.data ?? {}) as { email?: NoticeEmail; reference?: string };
    if (!notice || !data.email) return null;
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, status: 'ACTIVE', emailVerifiedAt: { not: null } },
      select: { email: true, locale: true },
    });
    if (!user?.email) return null;
    if (NEW_WORK.includes(data.email)) {
      // A busy seller gets one email an hour until they look, not one for every inquiry. Only
      // notices that were emailed count, or steady work would never be announced again.
      const announced = await this.prisma.notification.count({
        where: {
          recipientId: userId, readAt: null, id: { not: notice.id },
          AND: [{ data: { path: ['email'], equals: data.email } }, { data: { path: ['emailed'], equals: true } }],
          createdAt: { lte: notice.createdAt, gt: new Date(notice.createdAt.getTime() - 60 * 60_000) },
        },
      });
      if (announced) return null;
      await this.prisma.notification.update({ where: { id: notice.id }, data: { data: { ...data, emailed: true } as any } });
    }
    const web = (this.config.get<string>('WEB_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
    return { to: user.email, ...noticeEmail(user.locale, data.email, { url: notice.link ? `${web}${notice.link}` : undefined, reference: data.reference }) };
  }

  // ── Who receives it. These never throw: a lost notice must not fail the action behind it. ──

  /** Every active member of an organization whose roles include `permission` ("namespace:resource:action"). Returns how many were reached. */
  async notifyTeam(tenantId: string | null | undefined, permission: string, notice: Notice): Promise<number> {
    if (!tenantId) return 0;
    const [namespace, resource, action] = permission.split(':');
    return this.deliver(notice, tenantId, () =>
      this.prisma.user.findMany({
        where: {
          tenantId, deletedAt: null, status: 'ACTIVE',
          ...activeRole({ permissions: { some: { permission: { namespace, resource, action } } } }),
        },
        select: { id: true },
      }),
    );
  }

  /**
   * The colleague a record belongs to. Records keep the name of whoever created them after that
   * person has left, and the news is the organization's: it then goes to those who hold `permission`.
   */
  async notifyMember(tenantId: string, userId: string | null | undefined, permission: string, notice: Notice): Promise<void> {
    try {
      const member = userId && (await this.prisma.user.count({ where: { id: userId, tenantId, deletedAt: null, status: 'ACTIVE' } }));
      if (!member) {
        await this.notifyTeam(tenantId, permission, notice);
        return;
      }
      await this.deliver(notice, tenantId, async () => [{ id: userId }]);
    } catch (error) {
      this.failed(notice, error);
    }
  }

  /** One person, whichever organization they are in, such as the customer of a booking. */
  async notifyUser(userId: string | null | undefined, notice: Notice): Promise<void> {
    if (userId) await this.deliver(notice, undefined, async () => [{ id: userId }]);
  }

  /** The travelers whose accounts are linked to these pilgrim records of the organization. */
  async notifyLinkedTravelers(tenantId: string, pilgrimIds: (string | null | undefined)[], notice: Notice): Promise<void> {
    const ids = pilgrimIds.filter((id): id is string => !!id);
    if (!ids.length) return;
    await this.deliver(notice, undefined, () => this.linkedTravelers(tenantId, ids));
  }

  private async linkedTravelers(tenantId: string, pilgrimIds: string[]) {
    const links = await this.prisma.pilgrimAccountLink.findMany({
      where: { tenantId, pilgrimId: { in: pilgrimIds }, status: 'ACTIVE', userId: { not: null } },
      select: { userId: true },
    });
    return [...new Set(links.map((l) => l.userId as string))].map((id) => ({ id }));
  }

  /**
   * Every platform administrator. One unread notice of each `kind` per person: what waits in a
   * queue is announced once, however much arrives, and again after the notice was read.
   */
  async notifyPlatformAdmins(kind: string, notice: Omit<Notice, 'type' | 'data'>): Promise<void> {
    await this.deliver({ ...notice, type: 'SYSTEM', data: { kind } }, undefined, async () => {
      const admins = await this.prisma.user.findMany({
        where: { deletedAt: null, status: 'ACTIVE', tenant: { type: 'PLATFORM' }, ...activeRole({ name: 'SUPER_ADMIN', tenantId: null }) },
        select: { id: true },
      });
      const unread = await this.prisma.notification.findMany({
        where: { recipientId: { in: admins.map((a) => a.id) }, type: 'SYSTEM', readAt: null, data: { path: ['kind'], equals: kind } },
        select: { recipientId: true },
      });
      const waiting = new Set(unread.map((n) => n.recipientId));
      return admins.filter((a) => !waiting.has(a.id));
    });
  }

  /** The travelers listed on a booking, once it is more than a draft and until it is closed. */
  async notifyTripChange(booking: { id: string; tenantId: string; status: string }, actorUserId: string | undefined, body: string): Promise<void> {
    if (['DRAFT', 'COMPLETED', 'CANCELLED', 'REFUNDED'].includes(booking.status)) return;
    const listed = await this.prisma.bookingPilgrim.findMany({ where: { bookingId: booking.id }, select: { pilgrimId: true } }).catch(() => []);
    await this.notifyLinkedTravelers(booking.tenantId, listed.map((p) => p.pilgrimId), {
      actorUserId, type: 'BOOKING_STATUS', title: 'Your trip booking changed', body, link: '/travel-plan', email: 'booking-changed',
    });
  }

  /**
   * Everyone who travels with or runs a trip group, once each: its active members, and the
   * travelers whose bookings are in it. The latter may not be members, so they are sent to their
   * travel plan instead of the group's page.
   */
  async notifyGroup(group: { id: string; tenantId: string }, notice: Omit<Notice, 'link'>, link: string | undefined): Promise<void> {
    const told = new Set<string>();
    await this.deliver({ ...notice, link }, undefined, async () => {
      const members = await this.prisma.groupMember.findMany({ where: { groupId: group.id, status: 'ACTIVE' }, select: { userId: true } });
      members.forEach((m) => told.add(m.userId));
      return members.map((m) => ({ id: m.userId }));
    });
    await this.deliver({ ...notice, link: '/travel-plan' }, undefined, async () => {
      const listed = await this.prisma.bookingPilgrim.findMany({
        where: { tenantId: group.tenantId, booking: { groupId: group.id, status: { notIn: ['DRAFT', 'CANCELLED', 'REFUNDED', 'COMPLETED'] } } },
        select: { pilgrimId: true },
      });
      return (await this.linkedTravelers(group.tenantId, listed.map((p) => p.pilgrimId))).filter((t) => !told.has(t.id));
    });
  }

  private async deliver(notice: Notice, tenantId: string | undefined, recipients: () => Promise<{ id: string }[]>): Promise<number> {
    let reached = 0;
    try {
      for (const { id } of await recipients()) {
        await this.fire({ ...notice, tenantId, recipientUserId: id }).then(() => (reached += 1), (error) => this.failed(notice, error));
      }
    } catch (error) {
      this.failed(notice, error);
    }
    return reached;
  }

  private failed(notice: Notice, error: unknown) {
    this.logger.warn(`notification ${notice.type} failed: ${(error as Error).message}`);
  }

  async findMine(userId: string, params: { page?: number; limit?: number; unreadOnly?: boolean }) {
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(50, Math.max(1, Number(params.limit ?? 20)));
    const where: any = { recipientId: userId };
    if (params.unreadOnly) where.readAt = null;
    const [items, total, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { recipientId: userId, readAt: null } }),
    ]);
    return { items, total, unread, page, limit };
  }

  async markRead(userId: string, ids: string[]) {
    if (!ids.length) return { updated: 0 };
    const res = await this.prisma.notification.updateMany({
      where: { id: { in: ids }, recipientId: userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: res.count };
  }

  async markAllRead(userId: string) {
    const res = await this.prisma.notification.updateMany({
      where: { recipientId: userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: res.count };
  }
}
