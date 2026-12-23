import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OtpCode, Prisma } from '@prisma/client';
import { lockUserSessions, OAUTH_PURPOSE, retireOAuthCodes } from './session-lock';
import * as bcrypt from 'bcryptjs';
import { randomBytes, createHash, randomInt } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { MailMessage, MailService } from '../mail/mail.service';
import { WaitingMailService } from '../mail/waiting-mail.service';
import { RbacService } from '../rbac/rbac.service';
import { AuditService } from '../audit/audit.service';
import { ContentFilterService } from '../content-filter/content-filter.service';
import { COMMUNITY_TENANT_SLUG } from '../rbac/catalog';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { OtpLoginDto } from './dto/otp-login.dto';
import { ACCESS_TOKEN_TYPE } from './strategies/jwt.strategy';
import { passwordResetEmail, verificationEmail, type EmailLocale } from './auth-emails';
import type { Principal } from './principal';
import { switchoverEndsAt, TERMS_PENDING } from './terms-switchover';

export interface JwtPayload {
  sub: string;
  email?: string | null;
  phone?: string | null;
  tenantId: string;
  tenantType: string;
  roles: string[];
  typ?: string;
  iat?: number;
  exp?: number;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SessionContext {
  userAgent?: string;
  ip?: string;
}

type UserWithRoles = Prisma.UserGetPayload<{ include: { userRoles: { include: { role: true } }; tenant: true } }>;

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** Version recorded when TERMS_VERSION is unset. Bump it (or set the variable) when the terms change. */
export const DEFAULT_TERMS_VERSION = '2026-12';
const opaqueToken = () => randomBytes(32).toString('base64url');
// A real bcrypt hash (cost 12) so an unknown email costs the same as a wrong password.
let dummyHash: string | undefined;
const timingHash = () => (dummyHash ??= bcrypt.hashSync(randomBytes(16).toString('hex'), 12));

export const PURPOSE = {
  RESET: 'password_reset',
  VERIFY_EMAIL: 'email_verify',
  OAUTH_TICKET: OAUTH_PURPOSE.TICKET,
  OAUTH_LINK: OAUTH_PURPOSE.LINK,
  OTP_LOGIN: 'login',
} as const;

/** A new verification email can be requested this long after the previous one. */
export const VERIFICATION_RESEND_COOLDOWN_SECONDS = 60;

/**
 * Stable `error.code` values for one-time links, so the web can tell a person
 * what actually happened instead of one generic "invalid or expired". The
 * tokens are 256-bit random values, so saying "already used" or "expired"
 * reveals nothing to anyone who does not already hold the link.
 */
type LinkKind = 'VERIFICATION' | 'RESET';
type LinkState = 'valid' | 'used' | 'expired' | 'invalid';

/**
 * How long a just-rotated refresh token is still answered: concurrent tabs, and a phone
 * that lost the answer and retries. A copy used inside it retires the owner's token, so
 * whichever of the two refreshes more than this long after the other ends the family.
 */
const ROTATION_GRACE_MS = 5 * 60_000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly BCRYPT_ROUNDS = 12;
  private readonly OTP_EXPIRY_MINUTES = 10;
  private readonly OTP_MAX_ATTEMPTS = 5;

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private config: ConfigService,
    private mail: MailService,
    private waitingMail: WaitingMailService,
    private rbac: RbacService,
    private audit: AuditService,
    private contentFilter: ContentFilterService,
  ) {
    waitingMail.define('PASSWORD_RESET', (userId) => this.resetMail(userId));
    waitingMail.define('VERIFY_EMAIL', async (userId) => {
      const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null, emailVerifiedAt: null } });
      return user?.email ? this.verificationMail(user) : null;
    });
  }

  // ── Configuration ──────────────────────────────────────────────────────

  get webUrl(): string {
    return (this.config.get<string>('WEB_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
  }

  get accessTtlSeconds(): number {
    return parseDuration(this.config.get<string>('JWT_EXPIRES_IN', '15m'), 900);
  }

  /** The terms of service a new account accepts (TERMS_VERSION; default the current published version). */
  get termsVersion(): string {
    return (this.config.get<string>('TERMS_VERSION') ?? DEFAULT_TERMS_VERSION).trim().slice(0, 40) || DEFAULT_TERMS_VERSION;
  }

  /**
   * Item 9: every new account must accept the terms. Returns what to store about it, or null when
   * the account may not be created. During the release switch-over (terms-switchover.ts) a sign-up
   * that does not mention the terms is let through and marked, so that the person is asked later.
   */
  termsForNewAccount(accepted: boolean | null | undefined): { termsAcceptedAt: Date | null; termsVersion: string } | null {
    if (accepted === true) return { termsAcceptedAt: new Date(), termsVersion: this.termsVersion };
    const unasked = accepted === undefined || accepted === null;
    if (unasked && switchoverEndsAt(this.config.get<string>('TERMS_SWITCHOVER_UNTIL')))
      return { termsAcceptedAt: null, termsVersion: TERMS_PENDING };
    return null;
  }

  get refreshTtlSeconds(): number {
    return parseDuration(this.config.get<string>('JWT_REFRESH_EXPIRES_IN', '7d'), 7 * 86400);
  }

  private get maxFailedLogins(): number {
    return Number(this.config.get<string>('AUTH_MAX_FAILED_LOGINS', '10'));
  }

  private get lockoutMinutes(): number {
    return Number(this.config.get<string>('AUTH_LOCKOUT_MINUTES', '15'));
  }

  /**
   * The instant at which every existing session stops being valid.
   *
   * A JWT `iat` only has one-second resolution, so a revocation recorded part
   * way through second T has to round UP to T+1. Rounding down left every
   * token minted earlier in that same second comparing as "not older than the
   * revocation", so it survived a sign-out-everywhere (or a password change)
   * for the rest of its 15-minute life. `generateTokens` mints `iat` at or
   * after this instant, so signing in straight after a revocation is not
   * caught by it.
   */
  static revocationInstant() {
    return new Date(Math.ceil(Date.now() / 1000) * 1000);
  }

  /** Shared organization for self-registered travelers (find-or-create). */
  async communityTenantId(): Promise<string> {
    const existing = await this.prisma.tenant.findUnique({ where: { slug: COMMUNITY_TENANT_SLUG } });
    if (existing) return existing.id;
    const t = await this.prisma.tenant.create({
      data: {
        slug: COMMUNITY_TENANT_SLUG,
        name: 'Umrah Connect Travelers',
        type: 'OPERATOR',
        status: 'ACTIVE',
        email: 'travelers@umrahconnect.io',
        country: 'SA',
      },
    });
    return t.id;
  }

  private loadUser(where: Prisma.UserWhereUniqueInput) {
    return this.prisma.user.findUnique({ where, include: { userRoles: { include: { role: true } }, tenant: true } });
  }

  // ── Registration ───────────────────────────────────────────────────────

  /**
   * Public signup always creates a Traveler in the community organization.
   * The client cannot choose an organization, a role or a status.
   */
  /** `locale` comes from the browser: it decides the language of emails until the person chooses one in Settings. */
  async register(dto: RegisterDto, ctx: SessionContext = {}, locale: EmailLocale = 'en'): Promise<AuthTokens> {
    const terms = this.termsForNewAccount(dto.acceptTerms);
    if (!terms) {
      throw new BadRequestException({
        code: 'TERMS_REQUIRED',
        message: 'Accept the Terms of Service and Privacy Policy to create an account.',
      });
    }
    const tenantId = await this.communityTenantId();
    const email = dto.email.trim().toLowerCase();

    const existing = await this.prisma.user.findFirst({
      where: {
        tenantId,
        OR: [{ email: { equals: email, mode: 'insensitive' } }, ...(dto.phone ? [{ phone: dto.phone }] : [])],
      },
    });
    if (existing) throw new ConflictException('An account with this email or phone already exists');

    // Other members see this name.
    await this.contentFilter.assertAllowed(`${dto.firstName} ${dto.lastName}`);

    const passwordHash = await bcrypt.hash(dto.password, this.BCRYPT_ROUNDS);
    const user = await this.prisma.user.create({
      data: {
        tenantId,
        email,
        phone: dto.phone,
        passwordHash,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        locale,
        status: 'PENDING_VERIFICATION',
        ...terms,
      },
    });
    await this.rbac.grantSystemRole(user.id, 'PILGRIM');
    // The account exists from here on: a slow or missing mail server must not hold up or fail the sign-up.
    if (this.mail.status.configured) await this.waitingMail.add('VERIFY_EMAIL', user.id);
    else this.logger.warn('Verification email not sent: email is not configured');
    await this.audit.log({
      tenantId, actorId: user.id, actorEmail: email, action: 'CREATE', namespace: 'core', resource: 'user',
      resourceId: user.id, metadata: { via: 'signup', roleInterest: dto.roleInterest ?? null },
    });

    return this.generateTokens((await this.loadUser({ id: user.id }))!, ctx);
  }

  // ── Login ──────────────────────────────────────────────────────────────

  async login(dto: LoginDto, ctx: SessionContext = {}): Promise<AuthTokens> {
    const email = dto.email.trim().toLowerCase();
    const candidates = await this.prisma.user.findMany({
      where: {
        email: { equals: email, mode: 'insensitive' },
        deletedAt: null,
        ...(dto.tenantId ? { tenantId: dto.tenantId } : {}),
      },
      include: { userRoles: { include: { role: true } }, tenant: true },
    });

    if (candidates.length === 0) {
      await bcrypt.compare(dto.password, timingHash());
      throw new UnauthorizedException('Invalid credentials');
    }

    const matched: UserWithRoles[] = [];
    for (const c of candidates) {
      if (c.passwordHash && (await bcrypt.compare(dto.password, c.passwordHash))) matched.push(c);
    }

    if (matched.length === 0) {
      // Only accounts that have a password can have it guessed. Counting
      // failures against a Google-only account let anyone lock its owner out
      // of Google Sign-In by typing wrong passwords for their email.
      await this.recordFailedLogin(candidates.filter((c) => c.passwordHash).map((c) => c.id));
      throw new UnauthorizedException('Invalid credentials');
    }
    if (matched.length > 1) {
      throw new UnauthorizedException({
        code: 'TENANT_REQUIRED',
        message: 'This email is registered in multiple workspaces. Select one to continue.',
        tenants: matched.map((m) => ({ id: m.tenant.id, name: m.tenant.name, slug: m.tenant.slug })),
      });
    }

    const user = matched[0];
    this.assertCanSignIn(user);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        lastLoginIp: ctx.ip?.slice(0, 64),
        loginCount: { increment: 1 },
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });

    return this.generateTokens(user, ctx);
  }

  /** Account-level checks shared by every sign-in method. */
  assertCanSignIn(user: UserWithRoles) {
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new UnauthorizedException('Too many failed sign-in attempts. Try again later or reset your password.');
    }
    if (user.status === 'LOCKED') {
      throw new UnauthorizedException('Account is locked. Contact your administrator.');
    }
    if (user.status === 'INACTIVE') {
      throw new UnauthorizedException('Your account has been suspended or deactivated. Contact your administrator.');
    }
    if (!user.tenant || user.tenant.deletedAt || ['SUSPENDED', 'CHURNED'].includes(user.tenant.status)) {
      throw new UnauthorizedException('Your organization is not active. Contact support.');
    }
  }

  private async recordFailedLogin(userIds: string[]) {
    const lockUntil = new Date(Date.now() + this.lockoutMinutes * 60_000);
    for (const id of userIds) {
      const u = await this.prisma.user.update({
        where: { id },
        data: { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true, lockedUntil: true },
      });
      if (u.failedLoginCount >= this.maxFailedLogins && !(u.lockedUntil && u.lockedUntil > new Date())) {
        await this.prisma.user.update({ where: { id }, data: { lockedUntil: lockUntil, failedLoginCount: 0 } });
        this.logger.warn(`Account ${id} temporarily locked after repeated failed sign-ins`);
      }
    }
  }

  // ── Tokens & sessions ──────────────────────────────────────────────────

  /**
   * Issues a session for `user`, as it was read when the sign-in was checked.
   *
   * With `familyId` (a refresh) the caller already holds the user's session lock. Without it
   * (a new sign-in: login, register, Google, OTP, onboarding) the family is created under the
   * same lock every revocation takes, after re-reading the account (R8): a password change,
   * reset, sign-out-everywhere or suspension that committed after the account was read wins,
   * and the sign-in is refused instead of leaving a session the revocation never saw. One that
   * commits after this returns revokes the new family like any other.
   */
  async generateTokens(
    user: UserWithRoles,
    ctx: SessionContext = {},
    familyId?: string,
    db: Pick<Prisma.TransactionClient, 'refreshToken'> = this.prisma,
  ): Promise<AuthTokens> {
    if (familyId) return this.mintTokens(user, ctx, familyId, db);
    return this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, user.id);
      const now = await tx.user.findUnique({
        where: { id: user.id },
        select: { passwordHash: true, sessionsRevokedAt: true, status: true, deletedAt: true },
      });
      const revokedSince =
        !!now?.sessionsRevokedAt &&
        (!user.sessionsRevokedAt || now.sessionsRevokedAt.getTime() > user.sessionsRevokedAt.getTime());
      if (
        !now ||
        now.deletedAt ||
        now.passwordHash !== user.passwordHash ||
        revokedSince ||
        now.status === 'LOCKED' ||
        now.status === 'INACTIVE'
      ) {
        throw new UnauthorizedException({
          code: 'SIGN_IN_SUPERSEDED',
          message: 'Your account changed while you were signing in. Please sign in again.',
        });
      }
      return this.mintTokens({ ...user, sessionsRevokedAt: now.sessionsRevokedAt }, ctx, undefined, tx);
    });
  }

  private async mintTokens(
    user: UserWithRoles,
    ctx: SessionContext,
    familyId: string | undefined,
    db: Pick<Prisma.TransactionClient, 'refreshToken'>,
  ): Promise<AuthTokens> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      tenantId: user.tenantId,
      tenantType: user.tenant?.type ?? 'OPERATOR',
      roles: (user.userRoles ?? [])
        .filter((ur) => !ur.expiresAt || ur.expiresAt > new Date())
        .map((ur) => ur.role.name),
      typ: ACCESS_TOKEN_TYPE,
      // Never mint a token that the user's own revocation cut-off would reject.
      // Signing in immediately after a sign-out-everywhere lands in the same
      // one-second bucket as the revocation, so the issue time is pushed past
      // it rather than letting the new session be born already invalid.
      iat: Math.max(
        Math.floor(Date.now() / 1000),
        user.sessionsRevokedAt ? Math.ceil(user.sessionsRevokedAt.getTime() / 1000) : 0,
      ),
    };
    const accessToken = this.jwtService.sign(payload, { expiresIn: this.accessTtlSeconds });

    const rawRefreshToken = randomBytes(48).toString('base64url');
    await db.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(rawRefreshToken),
        ...(familyId ? { familyId } : {}),
        expiresAt: new Date(Date.now() + this.refreshTtlSeconds * 1000),
        userAgent: ctx.userAgent?.slice(0, 255),
        ipAddress: ctx.ip?.slice(0, 64),
      },
    });

    return { accessToken, refreshToken: rawRefreshToken, expiresIn: this.accessTtlSeconds };
  }

  /**
   * Rotating refresh, one token family per sign-in on a device. A family has one
   * live token at a time, so a copied token cannot grow a second branch of its own.
   *
   * - A token that was signed out or revoked is simply refused. It says nothing
   *   about theft: any device that was offline when the password changed holds one.
   * - A token rotated moments ago is answered, as long as its family is alive: a
   *   second tab, or a client whose answer got lost. The live token it replaces counts
   *   as rotated too, so whoever still holds that one trips the rule below.
   * - A token rotated longer ago has been copied, or its device was cut off for
   *   longer than the grace. Its family ends and every issued access token must
   *   renew, so a thief's copy dies at once. The user's other devices renew and stay
   *   signed in.
   */
  async refreshTokens(refreshToken: string, ctx: SessionContext = {}): Promise<AuthTokens> {
    const refused = () => new UnauthorizedException('Invalid or expired refresh token');
    if (!refreshToken) throw refused();
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (!stored) throw refused();
    if (stored.revokedAt && !stored.rotatedAt) throw refused();
    if (stored.rotatedAt && Date.now() - stored.rotatedAt.getTime() > ROTATION_GRACE_MS) {
      await this.endFamilyAfterReuse(stored.userId, stored.familyId);
      throw refused();
    }
    if (!stored.rotatedAt && stored.expiresAt < new Date()) throw refused();

    const user = await this.loadUser({ id: stored.userId });
    if (!user || user.deletedAt) throw refused();
    // The temporary lock stops password guessing. A session that already exists is not a guess,
    // and refusing it here would let anyone who knows an email sign its owner out.
    this.assertCanSignIn({ ...user, lockedUntil: null });

    // In one transaction, so a duplicate waits for the successor instead of finding the
    // family empty, and a sign-out either ends the successor too or happens first.
    return this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, stored.userId);
      const now = new Date();
      const rotated = await tx.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: now, rotatedAt: now },
      });
      if (rotated.count === 0) throw refused();
      // R13: the cut-off as it stands under the lock. Another device's reuse can move it after
      // `user` was read, and an access token issued before it would be born revoked.
      const cutoff = await tx.user.findUnique({ where: { id: stored.userId }, select: { sessionsRevokedAt: true } });
      return this.generateTokens({ ...user, sessionsRevokedAt: cutoff?.sessionsRevokedAt ?? null }, ctx, stored.familyId, tx);
    });
  }

  private async endFamilyAfterReuse(userId: string, familyId: string) {
    const ended = await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, userId);
      const { count } = await tx.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count) await tx.user.update({ where: { id: userId }, data: { sessionsRevokedAt: AuthService.revocationInstant() } });
      return count;
    });
    if (ended) this.logger.warn(`Refresh token reuse detected for user ${userId}; that device's session was ended`);
  }

  /** Ends the sign-in this token belongs to, including any successor it already has. */
  async revokeRefreshToken(refreshToken: string): Promise<void> {
    if (!refreshToken) return;
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      select: { familyId: true, userId: true },
    });
    if (!stored) return;
    await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, stored.userId);
      await tx.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }

  async revokeAllSessions(userId: string) {
    await this.prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, userId);
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.user.update({ where: { id: userId }, data: { sessionsRevokedAt: AuthService.revocationInstant() } });
      await retireOAuthCodes(tx, userId);
    });
  }

  /**
   * The sign-in identities of an account that do not prove its own email address. While an
   * account's email is unverified, whoever registered it may have linked one of these; they
   * go when the owner of the address takes the account over.
   */
  static unprovenIdentities(userId: string, email: string | null): Prisma.UserIdentityWhereInput {
    return {
      userId,
      OR: [
        { email: null },
        { emailVerified: false },
        { NOT: { email: { equals: email ?? '', mode: 'insensitive' } } },
      ],
    };
  }

  async profile(principal: Principal) {
    const user = await this.prisma.user.findUnique({
      where: { id: principal.sub },
      select: {
        id: true, email: true, phone: true, firstName: true, lastName: true, avatarUrl: true, status: true,
        emailVerifiedAt: true, locale: true, timezone: true, createdAt: true, passwordHash: true, termsVersion: true,
        tenant: { select: { id: true, name: true, slug: true, type: true, status: true } },
        identities: { select: { provider: true, email: true, createdAt: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const permissions = await this.rbac.getUserPermissions(principal.sub, principal.tenantId);
    const { passwordHash, termsVersion, ...rest } = user;
    return {
      ...principal,
      ...rest,
      hasPassword: !!passwordHash,
      emailVerified: !!user.emailVerifiedAt,
      /** The website and app ask for the terms before anything else. */
      termsRequired: termsVersion === TERMS_PENDING,
      permissions,
    };
  }

  /** The answer of somebody who joined during the switch-over. Changes nothing for anybody else. */
  async acceptTerms(principal: Principal) {
    const { count } = await this.prisma.user.updateMany({
      where: { id: principal.sub, termsVersion: TERMS_PENDING },
      data: { termsAcceptedAt: new Date(), termsVersion: this.termsVersion },
    });
    if (count) {
      await this.audit.log({
        tenantId: principal.tenantId, actorId: principal.sub, action: 'UPDATE', namespace: 'core',
        resource: 'user_terms', resourceId: principal.sub, metadata: { termsVersion: this.termsVersion },
      });
    }
    return { termsRequired: false };
  }

  /**
   * Wrong input is a 400 with a stable code, not a 401: the session itself is
   * fine, and a 401 here made the web client treat a typo as an expired session.
   */
  async changePassword(principal: Principal, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: principal.sub } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.passwordHash) {
      throw new BadRequestException({
        code: 'PASSWORD_NOT_SET',
        message: 'This account signs in with Google and has no password yet. Use "Set a password" to receive a link by email.',
      });
    }
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      throw new BadRequestException({ code: 'CURRENT_PASSWORD_INCORRECT', message: 'Current password is incorrect.' });
    }
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      throw new BadRequestException({ code: 'PASSWORD_UNCHANGED', message: 'Choose a new password that is different from your current one.' });
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await bcrypt.hash(newPassword, this.BCRYPT_ROUNDS) },
    });
    await this.revokeAllSessions(user.id);
    await this.audit.log({
      tenantId: user.tenantId, actorId: user.id, actorEmail: user.email ?? undefined, action: 'UPDATE',
      namespace: 'core', resource: 'user_password', resourceId: user.id,
    });
    // Every session is revoked, this one included, so the web must sign in again.
    return { message: 'Password changed. Sign in again with your new password.', sessionsRevoked: true };
  }

  // ── One-time tokens (reset, verification, OAuth tickets) ───────────────

  private async issueOneTimeToken(purpose: string, userId: string, email: string | null, ttlMinutes: number) {
    await this.prisma.otpCode.updateMany({
      where: { userId, purpose, usedAt: null },
      data: { usedAt: new Date() },
    });
    const token = opaqueToken();
    await this.prisma.otpCode.create({
      data: {
        userId,
        email,
        purpose,
        codeHash: sha256(token),
        expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
      },
    });
    return token;
  }

  /** Atomically consumes a one-time token; returns its user id or null. */
  async consumeOneTimeToken(purpose: string, token: string): Promise<string | null> {
    const row = await this.prisma.otpCode.findFirst({
      where: { codeHash: sha256(token), purpose, usedAt: null, expiresAt: { gt: new Date() } },
    });
    if (!row?.userId) return null;
    const claimed = await this.prisma.otpCode.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    return claimed.count === 1 ? row.userId : null;
  }

  /**
   * Consumes an emailed link (verification or reset) and says precisely why it
   * cannot be used. "Used" also covers a link replaced by a newer one, because
   * issuing a link retires the earlier ones.
   */
  private async redeemLink(kind: LinkKind, purpose: string, token: string): Promise<OtpCode & { userId: string }> {
    const row = await this.prisma.otpCode.findFirst({ where: { codeHash: sha256(token), purpose } });
    let state: LinkState = 'valid';
    if (!row?.userId) state = 'invalid';
    else if (row.usedAt) state = 'used';
    else if (row.expiresAt <= new Date()) state = 'expired';
    else {
      const claimed = await this.prisma.otpCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (claimed.count !== 1) state = 'used';
    }
    if (state === 'valid') return row as OtpCode & { userId: string };

    const verified = state === 'used' && kind === 'VERIFICATION'
      ? !!(await this.prisma.user.findUnique({ where: { id: row!.userId! }, select: { emailVerifiedAt: true } }))?.emailVerifiedAt
      : undefined;
    const messages: Record<LinkKind, Record<Exclude<LinkState, 'valid'>, string>> = {
      VERIFICATION: {
        invalid: 'This verification link is not valid. Open the most recent link from your email, or request a new one.',
        used: verified
          ? 'This verification link has already been used. Your email address is confirmed.'
          : 'This verification link has already been used or was replaced by a newer one. Request a new link.',
        expired: 'This verification link has expired. Request a new one.',
      },
      RESET: {
        invalid: 'This password reset link is not valid. Request a new one from the sign-in page.',
        used: 'This password reset link has already been used or was replaced by a newer one. Request a new link if you still need it.',
        expired: 'This password reset link has expired. Request a new one from the sign-in page.',
      },
    };
    throw new UnauthorizedException({
      code: `${kind}_LINK_${state.toUpperCase()}`,
      message: messages[kind][state],
      ...(verified === undefined ? {} : { details: { emailVerified: verified } }),
    });
  }

  async issueOAuthTicket(userId: string) {
    return this.issueOneTimeToken(PURPOSE.OAUTH_TICKET, userId, null, 2);
  }

  async issueLinkIntent(userId: string) {
    return this.issueOneTimeToken(PURPOSE.OAUTH_LINK, userId, null, 5);
  }

  async exchangeOAuthTicket(ticket: string, ctx: SessionContext = {}): Promise<AuthTokens> {
    const invalid = () =>
      new UnauthorizedException({
        code: 'OAUTH_TICKET_INVALID',
        message: 'This Google sign-in has expired or was already completed. Start Google sign-in again.',
      });
    const userId = await this.consumeOneTimeToken(PURPOSE.OAUTH_TICKET, ticket);
    if (!userId) throw invalid();
    const user = await this.loadUser({ id: userId });
    if (!user || user.deletedAt) throw invalid();
    this.assertCanSignIn(user);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), lastLoginIp: ctx.ip?.slice(0, 64), loginCount: { increment: 1 } },
    });
    return this.generateTokens(user, ctx);
  }

  // ── Password reset ─────────────────────────────────────────────────────

  async forgotPassword(email: string): Promise<{ message: string; delivery: string }> {
    const generic = 'If an account exists for that email, a reset link has been sent.';
    const normalized = email.trim().toLowerCase();
    const users = await this.prisma.user.findMany({
      where: { email: { equals: normalized, mode: 'insensitive' }, deletedAt: null, status: { not: 'INACTIVE' } },
      select: { id: true },
    });
    if (!this.mail.canDeliver) {
      // Do not pretend: without a mail transport nobody can receive the link.
      throw new ServiceUnavailableException('Password reset email is temporarily unavailable. Contact support.');
    }
    for (const user of users) {
      // Sent after the answer, which must take as long whether or not the address has an account.
      await this.waitingMail.add('PASSWORD_RESET', user.id);
    }
    return { message: generic, delivery: 'email' };
  }

  /** Built when it is sent: the link exists only in the email, never in the waiting list. */
  private async resetMail(userId: string): Promise<MailMessage | null> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, status: { not: 'INACTIVE' } },
      include: { tenant: { select: { name: true, slug: true } } },
    });
    if (!user?.email) return null;
    const token = await this.issueOneTimeToken(PURPOSE.RESET, user.id, user.email, 30);
    const link = `${this.webUrl}/reset-password?token=${encodeURIComponent(token)}`;
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    // Travelers share an internal organization that means nothing to them.
    const organization = user.tenant && user.tenant.slug !== COMMUNITY_TENANT_SLUG ? user.tenant.name : 'Umrah Connect';
    return { to: user.email, ...passwordResetEmail({ ...user, hasPassword: !!user.passwordHash }, organization, link, expiresAt) };
  }

  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    const { userId } = await this.redeemLink('RESET', PURPOSE.RESET, token);
    const passwordHash = await bcrypt.hash(newPassword, this.BCRYPT_ROUNDS);
    const user = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { passwordHash, failedLoginCount: 0, lockedUntil: null },
      });
      if (!updated.emailVerifiedAt) {
        await tx.userIdentity.deleteMany({ where: AuthService.unprovenIdentities(updated.id, updated.email) });
      }
      return updated;
    });
    await this.revokeAllSessions(userId);
    await this.audit.log({
      tenantId: user.tenantId, actorId: user.id, actorEmail: user.email ?? undefined, action: 'UPDATE',
      namespace: 'core', resource: 'user_password', resourceId: user.id, metadata: { via: 'reset' },
    });
    return { message: 'Password updated — you can now sign in.' };
  }

  // ── Email verification ─────────────────────────────────────────────────

  async sendVerificationEmail(userId: string): Promise<{ delivered: boolean; alreadyVerified?: boolean }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.email) throw new BadRequestException('This account has no email address');
    if (user.emailVerifiedAt) return { delivered: false, alreadyVerified: true };
    if (!this.mail.canDeliver) {
      throw new ServiceUnavailableException('Verification email is temporarily unavailable.');
    }
    // Per-account cooldown: the route throttle is per IP, which does not stop
    // one signed-in account from flooding its own inbox from several networks.
    const previous = await this.prisma.otpCode.findFirst({
      where: { userId: user.id, purpose: PURPOSE.VERIFY_EMAIL },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    // A link made for an email that could not be sent reached nobody, so it holds nothing up.
    const unsent = await this.prisma.waitingEmail.count({
      where: { userId: user.id, kind: 'VERIFY_EMAIL', lastError: { not: null } },
    });
    const wait = previous && !unsent
      ? Math.ceil((previous.createdAt.getTime() + VERIFICATION_RESEND_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000)
      : 0;
    if (wait > 0) {
      throw new HttpException(
        {
          code: 'VERIFICATION_COOLDOWN',
          message: `A verification email was sent recently. You can request another in ${wait} seconds.`,
          details: { retryAfterSeconds: wait },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const result = await this.mail.send(await this.verificationMail(user)).catch(async (err: Error) => {
      this.logger.warn(`Verification email not sent: ${err.message}`);
      // Nothing arrived, so the next request must not be held back by the cooldown.
      await this.prisma.otpCode.deleteMany({
        where: { userId: user.id, purpose: PURPOSE.VERIFY_EMAIL, createdAt: { gt: previous?.createdAt ?? new Date(0) } },
      });
      throw new ServiceUnavailableException('The verification email could not be sent. Try again in a few minutes.');
    });
    // This one replaces the email that may still be waiting since sign-up.
    await this.waitingMail.remove('VERIFY_EMAIL', user.id);
    return { delivered: result.delivered };
  }

  private async verificationMail(user: { id: string; email: string | null } & Parameters<typeof verificationEmail>[0]) {
    const token = await this.issueOneTimeToken(PURPOSE.VERIFY_EMAIL, user.id, user.email, 24 * 60);
    const link = `${this.webUrl}/verify-email?token=${encodeURIComponent(token)}`;
    return { to: user.email!, ...verificationEmail(user, link, new Date(Date.now() + 24 * 3600_000)) };
  }

  async confirmEmail(token: string) {
    const { userId } = await this.redeemLink('VERIFICATION', PURPOSE.VERIFY_EMAIL, token);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
        ...(user.status === 'PENDING_VERIFICATION' ? { status: 'ACTIVE' } : {}),
      },
    });
    return { message: 'Email confirmed.', emailVerified: true };
  }

  // ── Phone OTP (requires an SMS provider) ───────────────────────────────

  private get smsConfigured(): boolean {
    return false; // No SMS provider is integrated. See docs/control-tower/BLOCKERS.md.
  }

  async sendOtp(phone: string, purpose: string = PURPOSE.OTP_LOGIN): Promise<void> {
    if (!this.smsConfigured) throw new ServiceUnavailableException('Phone sign-in is not available.');
    const code = randomInt(100000, 1000000).toString();
    await this.prisma.otpCode.create({
      data: { phone, codeHash: sha256(code), purpose, expiresAt: new Date(Date.now() + this.OTP_EXPIRY_MINUTES * 60_000) },
    });
  }

  async verifyOtp(dto: OtpLoginDto, ctx: SessionContext = {}): Promise<AuthTokens> {
    if (!this.smsConfigured) throw new ServiceUnavailableException('Phone sign-in is not available.');
    const record = await this.prisma.otpCode.findFirst({
      where: { phone: dto.phone, purpose: PURPOSE.OTP_LOGIN, usedAt: null, expiresAt: { gte: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!record || record.attempts >= this.OTP_MAX_ATTEMPTS) throw new UnauthorizedException('Invalid or expired code');
    if (record.codeHash !== sha256(dto.code)) {
      await this.prisma.otpCode.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
      throw new UnauthorizedException('Invalid or expired code');
    }
    await this.prisma.otpCode.update({ where: { id: record.id }, data: { usedAt: new Date() } });
    // Only existing accounts may sign in by phone; the organization is never taken from the client.
    const users = await this.prisma.user.findMany({
      where: { phone: dto.phone, deletedAt: null },
      include: { userRoles: { include: { role: true } }, tenant: true },
    });
    if (users.length !== 1) throw new UnauthorizedException('Invalid or expired code');
    this.assertCanSignIn(users[0]);
    return this.generateTokens(users[0], ctx);
  }
}

export function parseDuration(value: string | undefined, fallbackSeconds: number): number {
  const m = /^(\d+)\s*([smhd]?)$/.exec(String(value ?? '').trim());
  if (!m) return fallbackSeconds;
  const n = Number(m[1]);
  return n * ({ s: 1, m: 60, h: 3600, d: 86400, '': 1 } as Record<string, number>)[m[2]];
}
