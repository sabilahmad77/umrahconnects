import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { StorageService, Visibility } from '../storage/storage.service';
import { MediaRegistryService } from '../storage/media-registry.service';
import { PaymentsService } from '../payments/payments.service';
import { COMMUNITY_TENANT_SLUG, ORG_ADMIN_ROLE_BY_TENANT_TYPE } from '../rbac/catalog';
import { AuthService } from './auth.service';
import { normalizeEmail } from '../pilgrims/account-links/link-rules';
import { withSystemScope } from '../../prisma/db-context';
import { closeOwnRequests, forgetNameInNotices, handOverWork, lockRequestsOf } from './departing-member';
import { assertNothingOpen, takeOffSale } from './organization-closure';
import { REMOVE_POSTS_SETTING } from '../retention/retention-settings';
import { lockOrganizationMembers, lockUserSessions } from './session-lock';
import { removeWrittenContent } from './written-content';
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
 * filtered here on the user's id. Two steps cross organizations: deleting the invitations
 * that organizations sent to this person's verified address, and ending the links between this
 * account and the traveler records operators hold.
 *
 * Left unchanged on purpose (the provider organization holds them as controller):
 * operator pilgrim records (passport, date of birth), hotel bookings
 * entered by a hotel, group memberships (a group's ownership is handed over), and content reports the
 * person filed (kept for moderation). See auth-fix.md. Posts and comments stay too, under
 * "Deleted user", unless ACCOUNT_DELETION_REMOVES_POSTS=true.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly media: MediaRegistryService,
    private readonly audit: AuditService,
    private readonly payments: PaymentsService,
    private readonly config: ConfigService,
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
    const inOrganization = user.tenant.slug !== COMMUNITY_TENANT_SLUG;

    const now = new Date();
    const { soleMember, offSale, work, requestsClosed, written } = await this.prisma.$transaction(async (tx) => {
      // Decided under a lock per organization: two administrators leaving at the same moment
      // must not each count the other as the one who stays.
      if (inOrganization) {
        await lockOrganizationMembers(tx, user.tenantId);
      }
      const staying = inOrganization ? await this.assertOrganizationCanContinue(tx, user) : undefined;
      const alone = staying?.alone ?? false;
      // Off sale first, then counted, in one transaction: a refusal puts everything back on sale.
      const taken = alone ? await takeOffSale(tx, user.tenantId, now) : { listings: 0, offers: 0 };
      if (alone) await assertNothingOpen(tx, user.tenantId);
      await lockRequestsOf(tx, userId);
      const handedOver = staying
        ? await handOverWork(tx, { userId, tenantId: user.tenantId, successorId: staying.administratorId, deletedName: DELETED_NAME }, now)
        : undefined;
      const closed = await closeOwnRequests(tx, userId, now);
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
      // Ended sessions stay (a reused token must still be recognised), without device or address.
      await tx.refreshToken.updateMany({ where: { userId }, data: { userAgent: null, ipAddress: null } });
      await forgetNameInNotices(tx, userId, DELETED_NAME);
      await tx.userIdentity.deleteMany({ where: { userId } });
      await tx.otpCode.deleteMany({ where: { userId } });
      await tx.userPreference.deleteMany({ where: { userId } });
      await tx.idempotencyKey.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { recipientId: userId } });
      // The person's own block list. Blocks other people placed on them stay: their posts stay
      // too, and must not reappear to someone who blocked them.
      await tx.userBlock.deleteMany({ where: { blockerUserId: userId } });
      // Group invitations sent to this address. Only a verified address is known to be theirs.
      if (user.email && user.emailVerifiedAt) {
        const invited = { inviteeEmail: { equals: user.email, mode: 'insensitive' as const } };
        await tx.groupInvite.updateMany({ where: { ...invited, status: 'PENDING' }, data: { status: 'REVOKED', respondedAt: now } });
        await tx.groupInvite.updateMany({ where: invited, data: { inviteeEmail: null } });
      }
      await tx.socialAccount.updateMany({
        where: { userId },
        data: {
          displayName: DELETED_NAME, headline: null, bio: null, avatarUrl: null, coverUrl: null, phone: null,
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
      const content = this.config.get<string>(REMOVE_POSTS_SETTING)?.trim() === 'true' ? await removeWrittenContent(tx, userId) : undefined;
      return { soleMember: alone, offSale: taken, work: handedOver, requestsClosed: closed, written: content };
    });

    // Stored files go after the account is closed: a storage outage must not keep it open.
    // The account is gone from here on, so a step that fails is counted and the rest still run.
    const media = await this.afterClose(userId, 'uploads', () => this.removeOwnMedia(userId, inOrganization, now), {
      removed: 0, kept: 0, failed: 1,
    });
    const kyc = soleMember
      ? await this.afterClose(userId, 'KYC documents', () => this.removeOrganizationKyc(user.tenantId), { removed: 0, failed: 1 })
      : { removed: 0, failed: 0 };
    const invitationsReceived = await this.afterClose(userId, 'invitations received', () => this.removeInvitationsTo(user), -1);
    const travelerLinks = await this.afterClose(userId, 'traveler links', () => this.endTravelerLinks(user, now), -1);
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
        mediaKeptByOrganization: media.kept,
        mediaFailed: media.failed,
        listingsTakenDown: offSale.listings,
        ...work,
        offersWithdrawn: offSale.offers + (work?.offersWithdrawn ?? 0),
        requestsClosed,
        ...(written && { writtenContentRemoved: written.removed, writtenContentHeldForReports: written.held }),
        invitationsReceivedRemoved: Math.max(invitationsReceived, 0),
        invitationsReceivedFailed: invitationsReceived < 0,
        travelerLinksEnded: Math.max(travelerLinks, 0),
        travelerLinksFailed: travelerLinks < 0,
        kycDocumentsRemoved: kyc.removed,
        kycDocumentsFailed: kyc.failed,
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
   * Returns whether the user is the organization's only member (its KYC documents then go too),
   * and otherwise the longest-standing administrator who stays, if there is one.
   */
  private async assertOrganizationCanContinue(
    db: Pick<Prisma.TransactionClient, 'user'>,
    user: {
      id: string;
      tenantId: string;
      tenant: { type: string };
      userRoles: { role: { name: string } }[];
    },
  ): Promise<{ alone: boolean; administratorId?: string }> {
    const adminRole = ORG_ADMIN_ROLE_BY_TENANT_TYPE[user.tenant.type];
    const others = await db.user.findMany({
      where: { tenantId: user.tenantId, id: { not: user.id }, deletedAt: null, status: { not: 'INACTIVE' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, status: true, userRoles: { select: { expiresAt: true, role: { select: { name: true } } } } },
    });
    const isAdmin = !!adminRole && user.userRoles.some((r) => r.role.name === adminRole);
    // Someone who can act as administrator now: not locked, and the role has not expired.
    const now = new Date();
    const anotherAdmin = others.find(
      (o) => o.status !== 'LOCKED' && o.userRoles.some((r) => r.role.name === adminRole && (!r.expiresAt || r.expiresAt > now)),
    );
    if (isAdmin && others.length > 0 && !anotherAdmin) {
      throw new ConflictException({
        code: 'ORG_OWNER_MUST_TRANSFER',
        message: 'You are the only administrator of your organization. Make another member an administrator first.',
      });
    }
    return { alone: others.length === 0, administratorId: anotherAdmin?.id };
  }

  /** Runs one clean-up step after the account is closed. Its failure is logged and reported, never thrown. */
  private async afterClose<T>(userId: string, step: string, run: () => Promise<T>, onFailure: T): Promise<T> {
    try {
      return await run();
    } catch (err) {
      this.logger.error(`Account deletion for user ${userId}: ${step} not cleaned up: ${(err as Error).message}`);
      return onFailure;
    }
  }

  /**
   * Invitations hold the address they were sent to, in the inviting organization's rows, which
   * this person's own scope cannot reach. Only a verified address is known to be theirs.
   */
  private async removeInvitationsTo(user: { email: string | null; emailVerifiedAt: Date | null }): Promise<number> {
    const invitedEmail = user.emailVerifiedAt ? normalizeEmail(user.email) : null;
    if (!invitedEmail) return 0;
    return withSystemScope('organizations.invitations', async () =>
      (await this.prisma.organizationInvitation.deleteMany({ where: { invitedEmail } })).count);
  }

  /**
   * Links to traveler records that operators hold. The operator's record stays; this account's
   * link to it ends, and the address the link was made with goes.
   */
  private async endTravelerLinks(user: { id: string; email: string | null; emailVerifiedAt: Date | null }, now: Date): Promise<number> {
    const invitedEmail = user.emailVerifiedAt ? normalizeEmail(user.email) : null;
    const mine = { OR: [{ userId: user.id }, ...(invitedEmail ? [{ invitedEmail }] : [])] };
    return withSystemScope('travelers.linked-records', async () => {
      const active = await this.prisma.pilgrimAccountLink.updateMany({
        where: { ...mine, status: 'ACTIVE' }, data: { status: 'UNLINKED', unlinkedAt: now },
      });
      const invited = await this.prisma.pilgrimAccountLink.updateMany({
        where: { ...mine, status: 'INVITED' }, data: { status: 'DECLINED', declinedAt: now },
      });
      await this.prisma.pilgrimAccountLink.updateMany({ where: mine, data: { invitedEmail: deletedEmail(user.id), tokenHash: null } });
      return active.count + invited.count;
    });
  }

  /** Deletes one stored file, or throws: "removed" is only counted when the file is gone. */
  private async erase(o: { storageKey: string; driver: string; visibility: Visibility }) {
    if (o.driver !== this.storage.driver) throw new Error(`stored with the inactive driver "${o.driver}"`);
    await this.storage.deleteObject(o);
  }

  /**
   * The user's uploads (avatars, post images). An image an organization still shows on its own
   * listings, hotels, rooms, vehicles or groups belongs to the organization and stays. A file
   * that could not be deleted is unregistered all the same; the orphan clean-up job retries it.
   */
  private async removeOwnMedia(
    userId: string,
    inOrganization: boolean,
    now: Date,
  ): Promise<{ removed: number; kept: number; failed: number }> {
    const objects = await this.prisma.mediaObject.findMany({
      where: { ownerUserId: userId, deletedAt: null },
      select: { id: true, storageKey: true, driver: true, visibility: true, url: true },
    });
    const out = { removed: 0, kept: 0, failed: 0 };
    const unregister: string[] = [];
    for (const o of objects) {
      try {
        if (inOrganization && (await this.media.organizationReferencesTo(o.url)).length) {
          out.kept++;
          continue;
        }
        unregister.push(o.id);
        await this.erase({ ...o, visibility: o.visibility as Visibility });
        out.removed++;
      } catch (err) {
        out.failed++;
        this.logger.warn(`Account deletion: media ${o.id} not removed: ${(err as Error).message}`);
      }
    }
    if (unregister.length) {
      await this.prisma.mediaObject.updateMany({ where: { id: { in: unregister } }, data: { deletedAt: now } });
    }
    return out;
  }

  /** The organization's KYC files, when the departing user was its only member. */
  private async removeOrganizationKyc(tenantId: string): Promise<{ removed: number; failed: number }> {
    const records = await this.prisma.tenantKyc.findMany({ where: { tenantId }, select: { id: true, documents: true } });
    const out = { removed: 0, failed: 0 };
    for (const kyc of records) {
      const docs = Array.isArray(kyc.documents) ? (kyc.documents as Array<Record<string, unknown>>) : [];
      for (const d of docs) {
        const key = typeof d.storageKey === 'string' ? d.storageKey : undefined;
        // Only keys inside this organization's own folder (kyc/<tenantId>/<file>).
        if (!key || !key.startsWith(`kyc/${tenantId}/`) || key.includes('..')) continue;
        try {
          await this.erase({ storageKey: key, driver: typeof d.driver === 'string' ? d.driver : 'local', visibility: 'private' });
          out.removed++;
        } catch (err) {
          out.failed++;
          this.logger.warn(`Account deletion: a KYC document of organization ${tenantId} was not removed: ${(err as Error).message}`);
        }
      }
      if (docs.length) await this.prisma.tenantKyc.update({ where: { id: kyc.id }, data: { documents: [] } });
    }
    // Files that were uploaded but never sent for review are in no record.
    const rest = await this.storage.removePrivateFolder(`kyc/${tenantId}`);
    out.removed += rest.removed;
    // A listed file that failed above is still in the folder: count it once.
    out.failed = Math.max(out.failed, rest.failed);
    return out;
  }
}
