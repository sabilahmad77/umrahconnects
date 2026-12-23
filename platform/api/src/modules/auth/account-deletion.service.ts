import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { StorageService, StorageDriver } from '../storage/storage.service';
import { PaymentsService } from '../payments/payments.service';
import { COMMUNITY_TENANT_SLUG, ORG_ADMIN_ROLE_BY_TENANT_TYPE } from '../rbac/catalog';
import { AuthService } from './auth.service';
import { lockUserSessions } from './session-lock';
import type { Principal } from './principal';

/** A Google-only account (no password) proves it is the owner by having signed in this recently. */
export const GOOGLE_REAUTH_WINDOW_MS = 10 * 60_000;
export const DELETED_NAME = 'Deleted user';
export const deletedEmail = (userId: string) => `deleted+${userId}@invalid`;

/**
 * Account deletion (item 8, Play Store requirement): DELETE /auth/me.
 *
 * Soft-deletes the account and strips the personal data the account itself holds. Records
 * other people rely on (payments, invoices, bookings, audit rows) stay for legal retention,
 * with the customer's name and contact details removed where they were copied in. Everything
 * runs in the caller's own database scope: every table written is either the user's own
 * (owner-user policy), the user's own organization (tenant policy), or exempt from RLS and
 * filtered here on the user's id. No system-scope reason is needed.
 *
 * Left unchanged on purpose (the provider organization holds them as controller):
 * operator pilgrim records (passport, date of birth), pilgrim account links, hotel bookings
 * entered by a hotel, group memberships and posts, social posts. See auth-fix.md.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly payments: PaymentsService,
  ) {}

  async deleteOwnAccount(principal: Principal, password?: string): Promise<void> {
    const userId = principal.sub;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { tenant: true, userRoles: { include: { role: true } } },
    });
    if (!user || user.deletedAt) throw new NotFoundException('Account not found');
    if (user.tenant.type === 'PLATFORM') {
      throw new ForbiddenException({
        code: 'ACCOUNT_DELETION_NOT_ALLOWED',
        message: 'Platform accounts are closed by another platform administrator.',
      });
    }

    await this.assertOwner(user.passwordHash, user.lastLoginAt, password);
    const soleMember = await this.assertOrganizationCanContinue(user);

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Under the lock every sign-in and refresh takes, so no session can be issued after this.
      await lockUserSessions(tx, userId);
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.user.update({
        where: { id: userId },
        data: {
          email: deletedEmail(userId),
          phone: null,
          firstName: 'Deleted',
          lastName: 'User',
          firstNameAr: null,
          lastNameAr: null,
          avatarUrl: null,
          passwordHash: null,
          mfaEnabled: false,
          mfaSecret: null,
          lastLoginIp: null,
          status: 'INACTIVE',
          deletedAt: now,
          sessionsRevokedAt: AuthService.revocationInstant(),
        },
      });
      await tx.userIdentity.deleteMany({ where: { userId } });
      await tx.otpCode.deleteMany({ where: { userId } });
      await tx.userPreference.deleteMany({ where: { userId } });
      await tx.idempotencyKey.deleteMany({ where: { userId } });
      await tx.socialAccount.updateMany({
        where: { userId },
        data: {
          displayName: DELETED_NAME, bio: null, avatarUrl: null, coverUrl: null, phone: null,
          nationality: null, city: null, travelInterests: [], preferredDateFrom: null, preferredDateTo: null,
        },
      });
      // Two-party marketplace records the provider must keep: only the copied contact details go.
      await tx.listingBooking.updateMany({
        where: { customerUserId: userId },
        data: { customerName: DELETED_NAME, customerEmail: null, customerPhone: null },
      });
      await tx.listingInquiry.updateMany({
        where: { fromUserId: userId },
        data: { fromName: DELETED_NAME, fromEmail: null, fromPhone: null },
      });
    });

    // Stored files go after the account is closed: a storage outage must not keep it open.
    const media = await this.removeOwnMedia(userId, now);
    const kyc = soleMember ? await this.removeOrganizationKyc(user.tenantId) : { removed: 0 };
    // B29: the payment provider's copy of the person's details, after the commit (it calls
    // the provider, which a rollback cannot undo). Runs in the person's own request scope.
    // Never throws; counts only.
    const customers = await this.payments.redactCustomerRecords(userId);

    // Our own row, with no personal data in it: no email, IP or user agent (the automatic
    // audit row is switched off for this route).
    await this.audit.log({
      tenantId: user.tenantId,
      actorId: userId,
      action: 'SOFT_DELETE',
      namespace: 'core',
      resource: 'user',
      resourceId: userId,
      metadata: {
        outcome: 'deleted',
        mediaRemoved: media.removed,
        mediaFailed: media.failed,
        kycDocumentsRemoved: kyc.removed,
        paymentCustomersRedacted: customers.redacted,
        paymentCustomersFailed: customers.failed,
        paymentCustomersSkipped: customers.skipped,
        paymentCustomersScopeDenied: customers.scopeDenied === true,
      },
    });
  }

  /** The person asking is the account owner, now. */
  private async assertOwner(passwordHash: string | null, lastLoginAt: Date | null, password?: string) {
    if (passwordHash) {
      if (!password) {
        throw new BadRequestException({ code: 'PASSWORD_REQUIRED', message: 'Enter your password to delete your account.' });
      }
      if (!(await bcrypt.compare(password, passwordHash))) {
        throw new BadRequestException({ code: 'PASSWORD_INCORRECT', message: 'That password is not correct.' });
      }
      return;
    }
    if (!lastLoginAt || Date.now() - lastLoginAt.getTime() > GOOGLE_REAUTH_WINDOW_MS) {
      throw new ForbiddenException({
        code: 'REAUTH_REQUIRED',
        message: 'Sign in with Google again, then delete your account within 10 minutes.',
      });
    }
  }

  /**
   * The sole administrator of an organization that has other members must hand it over first.
   * Returns whether the user is the organization's only member (its KYC documents then go too).
   */
  private async assertOrganizationCanContinue(user: {
    id: string;
    tenantId: string;
    tenant: { type: string; slug: string };
    userRoles: { role: { name: string } }[];
  }): Promise<boolean> {
    if (user.tenant.slug === COMMUNITY_TENANT_SLUG) return false;
    const adminRole = ORG_ADMIN_ROLE_BY_TENANT_TYPE[user.tenant.type];
    const others = await this.prisma.user.findMany({
      where: { tenantId: user.tenantId, id: { not: user.id }, deletedAt: null, status: { not: 'INACTIVE' } },
      select: { userRoles: { select: { role: { select: { name: true } } } } },
    });
    const isAdmin = !!adminRole && user.userRoles.some((r) => r.role.name === adminRole);
    const anotherAdmin = others.some((o) => o.userRoles.some((r) => r.role.name === adminRole));
    if (isAdmin && others.length > 0 && !anotherAdmin) {
      throw new ConflictException({
        code: 'ORG_OWNER_MUST_TRANSFER',
        message: 'You are the only administrator of your organization. Make another member an administrator first.',
      });
    }
    return others.length === 0;
  }

  /** The user's uploads (avatars, post images, documents). Failures are counted, not fatal. */
  private async removeOwnMedia(userId: string, now: Date): Promise<{ removed: number; failed: number }> {
    const objects = await this.prisma.mediaObject.findMany({
      where: { ownerUserId: userId, deletedAt: null },
      select: { id: true, storageKey: true, driver: true, visibility: true },
    });
    let removed = 0;
    let failed = 0;
    for (const o of objects) {
      try {
        if (o.visibility === 'public') await this.storage.removePublicMedia(o.storageKey);
        else await this.storage.remove(o.storageKey, o.driver as StorageDriver);
        removed++;
      } catch (err) {
        failed++;
        this.logger.warn(`Account deletion: media ${o.id} not removed: ${(err as Error).message}`);
      }
    }
    if (objects.length) {
      await this.prisma.mediaObject.updateMany({ where: { ownerUserId: userId, deletedAt: null }, data: { deletedAt: now } });
    }
    return { removed, failed };
  }

  /** The organization's KYC files, when the departing user was its only member. */
  private async removeOrganizationKyc(tenantId: string): Promise<{ removed: number }> {
    const records = await this.prisma.tenantKyc.findMany({ where: { tenantId }, select: { id: true, documents: true } });
    let removed = 0;
    for (const kyc of records) {
      const docs = Array.isArray(kyc.documents) ? (kyc.documents as Array<Record<string, unknown>>) : [];
      for (const d of docs) {
        const key = typeof d.storageKey === 'string' ? d.storageKey : undefined;
        // Only keys inside this organization's own folder (kyc/<tenantId>/<file>).
        if (!key || !key.startsWith(`kyc/${tenantId}/`) || key.includes('..')) continue;
        await this.storage.remove(key, (typeof d.driver === 'string' ? d.driver : 'local') as StorageDriver);
        removed++;
      }
      if (docs.length) await this.prisma.tenantKyc.update({ where: { id: kyc.id }, data: { documents: [] } });
    }
    return { removed };
  }
}
