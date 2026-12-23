import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PreferencesService } from '../preferences/preferences.service';

export interface NotificationInput {
  tenantId?: string;
  recipientUserId: string;
  actorUserId?: string;
  type: string;
  title: string;
  body?: string;
  link?: string;
  data?: Record<string, unknown>;
}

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
  ) {
    // fire() consults each recipient's in-app preferences, so the settings page
    // may offer the per-category switches (they would do nothing otherwise).
    preferences.markInAppEnforced();
  }

  /**
   * Server-side trigger called by other services to fire a notification.
   * No HTTP exposure — invoked via NotificationsService.fire(...) from
   * SocialService, MarketplaceRequestsService, ConnectionsService, etc.
   */
  async fire(input: NotificationInput) {
    // Don't notify yourself
    if (input.actorUserId === input.recipientUserId) return null;
    // A category the recipient switched off is not stored at all (SYSTEM never mutes).
    if (!(await this.preferences.allowsInApp(input.recipientUserId, input.type))) return null;
    return this.prisma.notification.create({
      data: {
        tenantId: input.tenantId,
        recipientId: input.recipientUserId,
        actorId: input.actorUserId,
        type: input.type as any,
        title: input.title,
        body: input.body,
        link: input.link,
        data: (input.data ?? {}) as any,
      },
    });
  }

  // ── Who receives it. These never throw: a lost notice must not fail the action behind it. ──

  /** Every active member of an organization whose roles include `permission` ("namespace:resource:action"). */
  async notifyTeam(tenantId: string | null | undefined, permission: string, notice: Notice): Promise<void> {
    if (!tenantId) return;
    const [namespace, resource, action] = permission.split(':');
    await this.deliver(notice, tenantId, () =>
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
      if (!member) return await this.notifyTeam(tenantId, permission, notice);
      await this.deliver(notice, tenantId, async () => [{ id: userId }]);
    } catch (error) {
      this.logger.warn(`notification ${notice.type} failed: ${(error as Error).message}`);
    }
  }

  /** One person outside the organization, such as the customer of a booking. */
  async notifyUser(userId: string | null | undefined, notice: Notice): Promise<void> {
    if (userId) await this.deliver(notice, undefined, async () => [{ id: userId }]);
  }

  /** The travelers whose accounts are linked to these pilgrim records of the organization. */
  async notifyLinkedTravelers(tenantId: string, pilgrimIds: (string | null | undefined)[], notice: Notice): Promise<void> {
    const ids = pilgrimIds.filter((id): id is string => !!id);
    if (!ids.length) return;
    await this.deliver(notice, undefined, async () => {
      const links = await this.prisma.pilgrimAccountLink.findMany({
        where: { tenantId, pilgrimId: { in: ids }, status: 'ACTIVE', userId: { not: null } },
        select: { userId: true },
      });
      return [...new Set(links.map((l) => l.userId as string))].map((id) => ({ id }));
    });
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

  private async deliver(notice: Notice, tenantId: string | undefined, recipients: () => Promise<{ id: string }[]>) {
    try {
      for (const { id } of await recipients()) await this.fire({ ...notice, tenantId, recipientUserId: id });
    } catch (error) {
      this.logger.warn(`notification ${notice.type} failed: ${(error as Error).message}`);
    }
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
