import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, SocialAccountType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ContentFilterService } from '../content-filter/content-filter.service';
import { NotificationsService } from '../notifications/notifications.service';
import { requireId } from '../../common/tenant-scope';
import { openOrganizationGroupsWhere } from '../groups/group-directory';
import { PUBLIC_GROUP_SELECT } from '../groups/group-public.select';
import { GroupAccess, GroupsService } from '../groups/groups.service';
import { COMMUNITY_TENANT_SLUG } from '../rbac/catalog';

/** Public profile projection — never phone, nationality, travel dates or moderation flags. */
export const PUBLIC_AUTHOR_SELECT = { id: true, userId: true, displayName: true, avatarUrl: true, isVerified: true } as const;

/** Message sender projection; `userId` lets clients block or report the sender. */
const SENDER_SELECT = { id: true, userId: true, displayName: true, avatarUrl: true } as const;

/** Moderation outcomes that remove content from everyone but its author. */
const HIDDEN_MODERATION = ['REJECTED', 'SHADOW_BANNED', 'HELD_FOR_REVIEW'] as const;
const HIDDEN_COMMENT_MODERATION = ['REJECTED', 'SHADOW_BANNED'] as const;

/** How long one trending ranking is reused, and how many posts it holds (hidden and blocked ones are skipped per viewer). */
const TRENDING_TTL_MS = 60_000;
const TRENDING_CANDIDATES = 500;

/** Accounts auto-created before names were derived from the user profile carry this placeholder. */
const LEGACY_PLACEHOLDER_NAME = 'User';

const ACCOUNT_TYPE_BY_TENANT_TYPE: Record<string, SocialAccountType> = {
  OPERATOR: 'OPERATOR',
  MU_ASSASA: 'OPERATOR',
  SUB_AGENT: 'SUB_AGENT',
  VENDOR_HOTEL: 'VENDOR_HOTEL',
  VENDOR_TRANSPORT: 'VENDOR_TRANSPORT',
  VENDOR_CATERING: 'VENDOR_CATERING',
  VENDOR_GUIDE: 'MUTAWIF',
  VENDOR_VISA: 'VISA_PROCESSOR',
};

/** Who is looking: resolved once per request. */
interface Viewer {
  userId: string;
  accountId: string | null;
  isVerified: boolean;
  roles: string[];
  /** Social accounts of the users this viewer has blocked: their posts, comments and messages are hidden. */
  blockedAccountIds: string[];
}

/** Report targets, reasons and statuses (coordinator contract, safety lane). */
export const REPORT_TARGET_TYPES = ['post', 'comment', 'message', 'user', 'group_post', 'group_comment'] as const;
export const REPORT_REASONS = ['spam', 'abuse', 'inappropriate', 'impersonation', 'other'] as const;
export const REPORT_STATUSES = ['open', 'actioned', 'dismissed'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

/** `openKey` while a report is open; NULL once resolved (see ContentReport in the schema). */
const OPEN_KEY = 'open';

/** One status and code for every refusal a block causes, so clients handle a single case. */
const blockedError = () =>
  new ForbiddenException({ code: 'BLOCKED', message: 'Messages to this person are not available' });

/** A moderator suspended this account (an actioned user report): it can read, but not reach other people. */
const assertNotSuspended = (account: { isSuspended: boolean }) => {
  if (account.isSuspended) {
    throw new ForbiddenException({ code: 'ACCOUNT_SUSPENDED', message: 'Your community account is suspended' });
  }
};

/** Marks a moderator alert in a notification's `data`, and where it opens. */
const REPORT_ALERT_KIND = 'content_report';
const REPORT_QUEUE_LINK = '/admin-reports';

/** The moderator acting on a report, for the audit log. */
interface Moderator {
  sub: string;
  email?: string | null;
}

interface Page {
  page?: number;
  limit?: number;
}

/*
 * Post visibility rules (PostVisibility enum):
 *   PUBLIC        every signed-in user
 *   FOLLOWER_SET  the author's followers (follows need no approval)
 *   VERIFIED_ONLY viewers whose social account is verified
 *   ROLE_SET      viewers holding one of post.targetRoles
 *   CUSTOM_SET    author only (no audience list is modelled)
 * The author always sees their own posts. Soft-deleted posts are never shown, and
 * REJECTED / SHADOW_BANNED / HELD_FOR_REVIEW posts are shown only to the author, as is
 * everything written by a suspended account.
 *
 * Comments: one reply level. A reply to a reply is attached to the top-level
 * comment it belongs to. Only a comment's author may edit or delete it; deleting a
 * top-level comment removes its replies too. Counts returned to clients are
 * computed from live rows, never from the denormalised counters (which seeded or
 * legacy data may have inflated); the counters are still maintained for sorting.
 */

/**
 * Prisma's `contains` is SQL LIKE/ILIKE and does not escape the pattern characters
 * (prisma.io filtering FAQ), so `%`, `_` and the escape character `\` are escaped
 * here and a search term always matches literally.
 */
const escapeLike = (term: string) => term.replace(/[\\%_]/g, (c) => `\\${c}`);

const normalizeTag = (tag: string) => tag.trim().replace(/^#+/, '').toLowerCase();
const normalizeTags = (tags?: string[]) => [...new Set((tags ?? []).map(normalizeTag).filter(Boolean))].slice(0, 20);

@Injectable()
export class SocialService {
  private readonly logger = new Logger(SocialService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly groups: GroupsService,
    private readonly contentFilter: ContentFilterService,
  ) {}

  // ── Accounts ──────────────────────────────────────────────────────────────────

  /** The user's social account, created on first use with a name taken from their user profile. */
  private async getOrCreateSocialAccount(userId: string, _tenantId?: string) {
    const existing = await this.prisma.socialAccount.findFirst({ where: { userId } });
    if (existing && existing.displayName !== LEGACY_PLACEHOLDER_NAME) return existing;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true, email: true, tenant: { select: { type: true, slug: true } } },
    });
    const fullName = [user?.firstName, user?.lastName].map((p) => (p ?? '').trim()).filter(Boolean).join(' ');
    const suggested = (fullName || user?.email?.split('@')[0] || '').slice(0, 100);
    // Names from Google or typed by an organization's staff never passed the sign-up check.
    const displayName = (await this.isNameAllowed(suggested)) ? suggested : 'Member';
    const type: SocialAccountType =
      user?.tenant?.slug === COMMUNITY_TENANT_SLUG
        ? 'PILGRIM'
        : ACCOUNT_TYPE_BY_TENANT_TYPE[user?.tenant?.type ?? ''] ?? 'OPERATOR';

    if (existing) {
      // One-off repair of accounts auto-created with the placeholder name (and the
      // wrong type): posts by every traveler used to show "User".
      if (!displayName) return existing;
      return this.prisma.socialAccount.update({ where: { id: existing.id }, data: { displayName, type } });
    }
    // skipDuplicates: when two first requests race, the loser simply reads the winner's row.
    await this.prisma.socialAccount.createMany({ data: [{ userId, type, displayName: displayName || 'Member' }], skipDuplicates: true });
    return this.prisma.socialAccount.findFirstOrThrow({ where: { userId } });
  }

  private async isNameAllowed(name: string) {
    try {
      await this.contentFilter.assertAllowed(name);
      return true;
    } catch (e) {
      if (e instanceof BadRequestException) return false;
      throw e;
    }
  }

  // ── Visibility ──────────────────────────────────────────────────────────────

  private async getViewer(userId: string, roles: string[] = []): Promise<Viewer> {
    const account = userId
      ? await this.prisma.socialAccount.findFirst({ where: { userId }, select: { id: true, isVerified: true } })
      : null;
    return {
      userId,
      accountId: account?.id ?? null,
      isVerified: !!account?.isVerified,
      roles: roles ?? [],
      blockedAccountIds: await this.blockedAccountIdsOf(userId),
    };
  }

  /** Social accounts of the users `userId` has blocked. */
  private async blockedAccountIdsOf(userId: string): Promise<string[]> {
    if (!userId) return [];
    const rows = await this.prisma.socialAccount.findMany({
      where: { user: { blocksReceived: { some: { blockerUserId: userId } } } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** True when `blockerUserId` has blocked `blockedUserId`. */
  private async hasBlocked(blockerUserId: string, blockedUserId: string) {
    const row = await this.prisma.userBlock.findUnique({
      where: { blockerUserId_blockedUserId: { blockerUserId, blockedUserId } },
      select: { createdAt: true },
    });
    return !!row;
  }

  private async followedAuthorIds(viewer: Viewer): Promise<string[]> {
    if (!viewer.accountId) return [];
    const follows = await this.prisma.follow.findMany({
      where: { followerId: viewer.accountId },
      select: { followedId: true },
    });
    return follows.map((f) => f.followedId);
  }

  /** Prisma filter for posts `viewer` may see (followed = accounts the viewer follows). */
  private visiblePostsWhere(viewer: Viewer, followed: string[], opts: { publicOnly?: boolean } = {}): Prisma.PostWhereInput {
    const audiences: Prisma.PostWhereInput[] = [{ visibility: 'PUBLIC' }];
    if (!opts.publicOnly) {
      if (followed.length) audiences.push({ visibility: 'FOLLOWER_SET', authorId: { in: followed } });
      if (viewer.isVerified) audiences.push({ visibility: 'VERIFIED_ONLY' });
      if (viewer.roles.length) audiences.push({ visibility: 'ROLE_SET', targetRoles: { hasSome: viewer.roles } });
    }
    // One "not hidden" condition around every audience, so the author is looked up once per post.
    const or: Prisma.PostWhereInput[] = [
      { moderationStatus: { notIn: [...HIDDEN_MODERATION] }, author: { isSuspended: false }, OR: audiences },
    ];
    if (!opts.publicOnly && viewer.accountId) or.push({ authorId: viewer.accountId });
    return {
      deletedAt: null,
      OR: or,
      ...(viewer.blockedAccountIds.length ? { authorId: { notIn: viewer.blockedAccountIds } } : {}),
    };
  }

  /** Comments `viewer` may see. */
  private visibleCommentsWhere(viewer: Viewer): Prisma.CommentWhereInput {
    return {
      deletedAt: null,
      OR: [
        { moderationStatus: { notIn: [...HIDDEN_COMMENT_MODERATION] }, author: { isSuspended: false } },
        ...(viewer.accountId ? [{ authorId: viewer.accountId }] : []),
      ],
      ...(viewer.blockedAccountIds.length ? { authorId: { notIn: viewer.blockedAccountIds } } : {}),
    };
  }

  /** Loads a post only if `viewer` may see it; otherwise the same 404 as an unknown id. */
  private async findVisiblePost(viewer: Viewer, postId: string) {
    const id = requireId(postId, 'Post');
    const followed = await this.followedAuthorIds(viewer);
    const post = await this.prisma.post.findFirst({
      where: { AND: [{ id }, this.visiblePostsWhere(viewer, followed)] },
      select: { id: true, authorId: true },
    });
    if (!post) throw new NotFoundException(`Post ${id} not found`);
    return post;
  }

  /** A comment on `postId` that `viewer` may see; otherwise 404. */
  private async findVisibleComment(viewer: Viewer, postId: string, commentId: string) {
    const id = requireId(commentId, 'Comment');
    const comment = await this.prisma.comment.findFirst({
      where: { AND: [{ id, postId }, this.visibleCommentsWhere(viewer)] },
      select: { id: true, parentId: true, authorId: true },
    });
    if (!comment) throw new NotFoundException('Comment not found');
    return comment;
  }

  // ── Presentation ────────────────────────────────────────────────────────────

  /** What a post read includes: the author and the viewer's own state. Counts are added by `presentPosts`. */
  private postInclude(viewer: Viewer) {
    return {
      author: { select: { ...PUBLIC_AUTHOR_SELECT, headline: true, profileVisibility: true } },
      ...(viewer.accountId
        ? {
            reactions: { where: { accountId: viewer.accountId }, select: { type: true } },
            savedBy: { where: { accountId: viewer.accountId }, select: { id: true } },
          }
        : {}),
    } satisfies Prisma.PostInclude;
  }

  /**
   * Shapes posts for clients. Like, share, comment and save counts come from grouped
   * queries over this page only (a relation `_count` would total every post first); moderation internals are never exposed, and the author alone sees
   * the moderation status and role audience of their own post.
   */
  private async presentPosts(posts: any[], viewer: Viewer) {
    if (!posts.length) return [];
    const ids = posts.map((p) => p.id);
    const [grouped, comments, saves] = await Promise.all([
      this.prisma.reaction.groupBy({
        by: ['postId', 'type'],
        where: { postId: { in: ids }, type: { in: ['LIKE', 'SHARE'] } },
        _count: { _all: true },
      }),
      this.prisma.comment.groupBy({
        by: ['postId'],
        where: { AND: [{ postId: { in: ids } }, this.visibleCommentsWhere(viewer)] },
        _count: { _all: true },
      }),
      this.prisma.savedPost.groupBy({ by: ['postId'], where: { postId: { in: ids } }, _count: { _all: true } }),
    ]);
    const commentCount = new Map(comments.map((g) => [g.postId, g._count._all]));
    const saveCount = new Map(saves.map((g) => [g.postId, g._count._all]));
    const reactionCount = (postId: string, type: string) =>
      grouped.find((g) => g.postId === postId && g.type === type)?._count._all ?? 0;

    return posts.map((p) => {
      const isMine = !!viewer.accountId && p.authorId === viewer.accountId;
      // The headline is part of the profile, so it follows "Who can see my profile".
      const { profileVisibility, headline, ...author } = p.author ?? {};
      const showHeadline = isMine || profileVisibility === 'PUBLIC';
      const own: { type: string }[] = p.reactions ?? [];
      return {
        id: p.id,
        authorId: p.authorId,
        author: p.author ? { ...author, headline: showHeadline ? headline : null } : p.author,
        type: p.type,
        visibility: p.visibility,
        body: p.body,
        structuredData: p.structuredData,
        mediaUrls: p.mediaUrls ?? [],
        attachmentUrl: p.attachmentUrl,
        tags: p.tags ?? [],
        language: p.language,
        expiresAt: p.expiresAt,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        editedAt: p.editedAt ?? null,
        likeCount: reactionCount(p.id, 'LIKE'),
        shareCount: reactionCount(p.id, 'SHARE'),
        commentCount: commentCount.get(p.id) ?? 0,
        saveCount: saveCount.get(p.id) ?? 0,
        likedByMe: own.some((r) => r.type === 'LIKE'),
        savedByMe: (p.savedBy?.length ?? 0) > 0,
        isMine,
        ...(isMine ? { moderationStatus: p.moderationStatus, targetRoles: p.targetRoles ?? [] } : {}),
        // Viewer-only arrays kept for existing clients (mobile) that read them.
        reactions: own,
        savedBy: p.savedBy ?? [],
      };
    });
  }

  private async presentPost(postId: string, viewer: Viewer) {
    const post = await this.prisma.post.findFirst({ where: { id: postId }, include: this.postInclude(viewer) });
    if (!post) throw new NotFoundException(`Post ${postId} not found`);
    return (await this.presentPosts([post], viewer))[0];
  }

  private presentComment(c: any, viewer: Viewer, replyCount?: number) {
    const isMine = !!viewer.accountId && c.authorId === viewer.accountId;
    return {
      id: c.id,
      postId: c.postId,
      parentId: c.parentId ?? null,
      body: c.body,
      author: c.author,
      createdAt: c.createdAt,
      editedAt: c.editedAt ?? null,
      isMine,
      // The server's rule, surfaced so clients never offer what would be refused.
      canEdit: isMine,
      canDelete: isMine,
      ...(replyCount !== undefined ? { replyCount } : {}),
      ...(isMine ? { moderationStatus: c.moderationStatus } : {}),
    };
  }

  // ── Media ─────────────────────────────────────────────────────────────────────

  /**
   * Post images must be public media this platform stored (POST /uploads):
   * `/uploads/<file>` locally or `<S3_PUBLIC_BASE_URL>/media/<file>` on R2.
   * Arbitrary URLs would turn posts into tracking pixels or hot-links.
   */
  private ownMedia(urls: string[] | undefined): string[] {
    if (!urls?.length) return [];
    const base = this.config.get<string>('S3_PUBLIC_BASE_URL')?.replace(/\/+$/, '');
    const fileName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
    const isOwn = (u: string) =>
      (u.startsWith('/uploads/') && fileName.test(u.slice('/uploads/'.length))) ||
      (!!base && u.startsWith(`${base}/media/`) && fileName.test(u.slice(`${base}/media/`.length)));
    for (const u of urls) {
      if (typeof u !== 'string' || !isOwn(u)) throw new BadRequestException('Post images must be uploaded through Umrah Connect');
    }
    return [...new Set(urls)];
  }

  // ── Notifications (best-effort: a failed notification never fails the action) ─

  private async notify(input: Parameters<NotificationsService['fire']>[0]) {
    try {
      // A user never hears from someone they blocked.
      if (input.actorUserId && (await this.hasBlocked(input.recipientUserId, input.actorUserId))) return;
      await this.notifications.fire(input);
    } catch (e) {
      this.logger.warn(`notification ${input.type} failed: ${(e as Error).message}`);
    }
  }

  private async accountUserId(accountId: string) {
    return (await this.prisma.socialAccount.findUnique({ where: { id: accountId }, select: { userId: true } }))?.userId;
  }

  // ── Feed ────────────────────────────────────────────────────────────────────

  async getFeed(tenantId: string, userId: string, query: any, roles: string[] = []) {
    const page = Math.max(1, Number(query?.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query?.limit ?? 20)));
    const { type, followingOnly } = query ?? {};
    const tag = typeof query?.tag === 'string' ? normalizeTag(query.tag) : '';
    // Free-text search over the body and tags; Prisma sends it as a bound parameter, and LIKE
    // pattern characters are escaped so the text matches literally.
    const search = typeof query?.search === 'string' ? query.search.trim().slice(0, 100) : '';

    const viewer = await this.getViewer(userId, roles);
    const followed = await this.followedAuthorIds(viewer);

    // Every post the viewer may see: public posts, their own, followers-only posts of
    // accounts they follow, verified-only and role-targeted posts they qualify for.
    const and: Prisma.PostWhereInput[] = [this.visiblePostsWhere(viewer, followed)];
    if (type) and.push({ type });
    if (tag) and.push({ tags: { has: tag } });
    if (search) {
      const searchTag = normalizeTag(search);
      and.push({
        OR: [
          { body: { contains: escapeLike(search), mode: 'insensitive' } },
          ...(searchTag ? [{ tags: { has: searchTag } }] : []),
        ],
      });
    }
    if (followingOnly) and.push({ authorId: { in: followed } });
    const where: Prisma.PostWhereInput = { AND: and };

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: this.postInclude(viewer),
      }),
      this.prisma.post.count({ where }),
    ]);

    return { items: await this.presentPosts(posts, viewer), total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  // ── Posts ───────────────────────────────────────────────────────────────────

  async createPost(tenantId: string, userId: string, dto: any, roles: string[] = []) {
    const text = String(dto.content ?? dto.body ?? '').trim();
    const mediaUrls = this.ownMedia(dto.mediaUrls);
    if (!text && !mediaUrls.length) throw new BadRequestException('Post content is required');
    if (dto.visibility === 'ROLE_SET' && !dto.targetRoles?.length) {
      throw new BadRequestException('targetRoles is required for ROLE_SET visibility');
    }
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    assertNotSuspended(account);
    await this.contentFilter.assertAllowed(text, ...normalizeTags(dto.tags));

    const post = await this.prisma.post.create({
      data: {
        authorId: account.id,
        type: dto.type ?? 'UPDATE',
        body: text,
        visibility: dto.visibility ?? 'PUBLIC',
        mediaUrls,
        tags: normalizeTags(dto.tags),
        language: dto.language ?? 'ar',
        targetRoles: dto.visibility === 'ROLE_SET' ? dto.targetRoles : [],
      },
    });
    await this.prisma.socialAccount.update({ where: { id: account.id }, data: { postCount: { increment: 1 } } });
    const viewer: Viewer = {
      userId, accountId: account.id, isVerified: account.isVerified, roles, blockedAccountIds: await this.blockedAccountIdsOf(userId),
    };
    return this.presentPost(post.id, viewer);
  }

  /** Single post with its visible comments inline (flat, oldest first — the mobile client reads them). */
  async findOnePost(userId: string, id: string, roles: string[] = []) {
    const viewer = await this.getViewer(userId, roles);
    const visible = await this.findVisiblePost(viewer, id);
    const [post, comments] = await Promise.all([
      this.presentPost(visible.id, viewer),
      this.prisma.comment.findMany({
        where: { AND: [{ postId: visible.id }, this.visibleCommentsWhere(viewer)] },
        orderBy: { createdAt: 'asc' },
        take: 200,
        include: { author: { select: PUBLIC_AUTHOR_SELECT } },
      }),
    ]);
    return { ...post, comments: comments.map((c) => this.presentComment(c, viewer)) };
  }

  // Alias for controller
  getPost = this.findOnePost.bind(this);

  /** The author's own, live post; anything else is the same 404 as an unknown id. */
  private async ownPost(userId: string, id: string) {
    const postId = requireId(id, 'Post');
    const account = await this.prisma.socialAccount.findFirst({ where: { userId } });
    const post = account
      ? await this.prisma.post.findFirst({ where: { id: postId, authorId: account.id, deletedAt: null } })
      : null;
    if (!account || !post) throw new NotFoundException(`Post ${postId} not found`);
    return { account, post };
  }

  async updatePost(tenantId: string, userId: string, id: string, dto: any, roles: string[] = []) {
    const { account, post } = await this.ownPost(userId, id);

    const data: Prisma.PostUpdateInput = {};
    if (dto.body !== undefined || dto.content !== undefined) {
      const text = String(dto.content ?? dto.body ?? '').trim();
      if (!text && !post.mediaUrls.length) throw new BadRequestException('Post content is required');
      if (text !== (post.body ?? '')) {
        data.body = text;
        data.editedAt = new Date();
      }
    }
    if (dto.tags !== undefined) data.tags = normalizeTags(dto.tags);
    if (dto.visibility !== undefined) data.visibility = dto.visibility;
    const visibility = dto.visibility ?? post.visibility;
    if (visibility === 'ROLE_SET') {
      const targetRoles = dto.targetRoles ?? post.targetRoles;
      if (!targetRoles?.length) throw new BadRequestException('targetRoles is required for ROLE_SET visibility');
      data.targetRoles = targetRoles;
    } else if (dto.visibility !== undefined) {
      data.targetRoles = [];
    }

    // Only what this edit changes: a word blocked later does not lock an old post.
    await this.contentFilter.assertAllowed(String(data.body ?? ''), ...((data.tags as string[] | undefined) ?? []).filter((t) => !post.tags.includes(t)));
    if (Object.keys(data).length) await this.prisma.post.update({ where: { id: post.id }, data });
    const viewer: Viewer = {
      userId, accountId: account.id, isVerified: account.isVerified, roles, blockedAccountIds: await this.blockedAccountIdsOf(userId),
    };
    return this.presentPost(post.id, viewer);
  }

  async deletePost(tenantId: string, userId: string, id: string) {
    const { account, post } = await this.ownPost(userId, id);
    await this.prisma.post.update({ where: { id: post.id }, data: { deletedAt: new Date() } });
    await this.prisma.socialAccount.updateMany({
      where: { id: account.id, postCount: { gt: 0 } },
      data: { postCount: { decrement: 1 } },
    });
    return { id: post.id, deleted: true };
  }

  // ── Comments ─────────────────────────────────────────────────────────────────

  /**
   * Top-level comments (newest first) or, with `parentId`, the replies to one
   * comment (oldest first, reading as a conversation). Both are paginated.
   */
  async listComments(userId: string, postId: string, query: { parentId?: string } & Page, roles: string[] = []) {
    const viewer = await this.getViewer(userId, roles);
    const post = await this.findVisiblePost(viewer, postId);
    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(50, Math.max(1, Number(query.limit ?? 10)));
    const parent = query.parentId ? await this.findVisibleComment(viewer, post.id, query.parentId) : null;

    const where: Prisma.CommentWhereInput = {
      AND: [{ postId: post.id, parentId: parent?.id ?? null }, this.visibleCommentsWhere(viewer)],
    };
    const [rows, total] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        orderBy: parent ? [{ createdAt: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { author: { select: PUBLIC_AUTHOR_SELECT } },
      }),
      this.prisma.comment.count({ where }),
    ]);

    let replyCounts = new Map<string, number>();
    if (!parent && rows.length) {
      const grouped = await this.prisma.comment.groupBy({
        by: ['parentId'],
        where: { AND: [{ postId: post.id, parentId: { in: rows.map((r) => r.id) } }, this.visibleCommentsWhere(viewer)] },
        _count: { _all: true },
      });
      replyCounts = new Map(grouped.map((g) => [g.parentId as string, g._count._all]));
    }

    return {
      items: rows.map((c) => this.presentComment(c, viewer, parent ? undefined : replyCounts.get(c.id) ?? 0)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async addComment(tenantId: string, userId: string, postId: string, dto: any, roles: string[] = []) {
    const text = String(dto.content ?? dto.body ?? '').trim();
    if (!text) throw new BadRequestException('Comment content is required');
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    assertNotSuspended(account);
    const viewer: Viewer = {
      userId, accountId: account.id, isVerified: account.isVerified, roles, blockedAccountIds: await this.blockedAccountIdsOf(userId),
    };
    const post = await this.findVisiblePost(viewer, postId);

    // One reply level: replying to a reply attaches to that reply's top-level comment.
    let parent: { id: string; parentId: string | null; authorId: string } | null = null;
    if (dto.parentId) {
      const target = await this.findVisibleComment(viewer, post.id, dto.parentId);
      parent = target.parentId ? await this.findVisibleComment(viewer, post.id, target.parentId) : target;
    }

    await this.contentFilter.assertAllowed(text);
    const comment = await this.prisma.comment.create({
      data: { postId: post.id, authorId: account.id, body: text, parentId: parent?.id ?? null },
      include: { author: { select: PUBLIC_AUTHOR_SELECT } },
    });
    await this.prisma.post.update({ where: { id: post.id }, data: { commentCount: { increment: 1 } } });

    const excerpt = text.slice(0, 140);
    const link = `/social?post=${post.id}`;
    const data = { postId: post.id, commentId: comment.id, ...(parent ? { parentId: parent.id } : {}) };
    const postAuthorUserId = await this.accountUserId(post.authorId);
    const parentAuthorUserId = parent ? await this.accountUserId(parent.authorId) : undefined;
    if (parentAuthorUserId) {
      await this.notify({
        tenantId, recipientUserId: parentAuthorUserId, actorUserId: userId, type: 'COMMENT_REPLY',
        title: `${account.displayName} replied to your comment`, body: excerpt, link, data,
      });
    }
    if (postAuthorUserId && postAuthorUserId !== parentAuthorUserId) {
      await this.notify({
        tenantId, recipientUserId: postAuthorUserId, actorUserId: userId, type: 'POST_COMMENT',
        title: `${account.displayName} commented on your post`, body: excerpt, link, data,
      });
    }

    return this.presentComment(comment, viewer, parent ? undefined : 0);
  }

  /** Only the author edits a comment; everyone else gets the 404 of an unknown id. */
  async updateComment(tenantId: string, userId: string, postId: string, commentId: string, dto: any, roles: string[] = []) {
    const text = String(dto?.content ?? dto?.body ?? '').trim();
    if (!text) throw new BadRequestException('Comment content is required');
    const viewer = await this.getViewer(userId, roles);
    const post = await this.findVisiblePost(viewer, postId);
    const comment = viewer.accountId
      ? await this.prisma.comment.findFirst({
          where: { id: requireId(commentId, 'Comment'), postId: post.id, authorId: viewer.accountId, deletedAt: null },
        })
      : null;
    if (!comment) throw new NotFoundException(`Comment ${commentId} not found`);

    if (text !== comment.body) await this.contentFilter.assertAllowed(text);
    const updated = await this.prisma.comment.update({
      where: { id: comment.id },
      data: text === comment.body ? {} : { body: text, editedAt: new Date() },
      include: { author: { select: PUBLIC_AUTHOR_SELECT } },
    });
    return this.presentComment(updated, viewer);
  }

  /** Only the author deletes a comment; a top-level comment takes its replies with it. */
  async deleteComment(tenantId: string, userId: string, postId: string, commentId: string, roles: string[] = []) {
    const viewer = await this.getViewer(userId, roles);
    const post = await this.findVisiblePost(viewer, postId);
    const comment = viewer.accountId
      ? await this.prisma.comment.findFirst({
          where: { id: requireId(commentId, 'Comment'), postId: post.id, authorId: viewer.accountId, deletedAt: null },
          select: { id: true, parentId: true },
        })
      : null;
    if (!comment) throw new NotFoundException(`Comment ${commentId} not found`);

    const now = new Date();
    const removed = await this.prisma.$transaction(async (tx) => {
      const self = await tx.comment.updateMany({ where: { id: comment.id, deletedAt: null }, data: { deletedAt: now } });
      const replies = comment.parentId
        ? { count: 0 }
        : await tx.comment.updateMany({ where: { parentId: comment.id, deletedAt: null }, data: { deletedAt: now } });
      const count = self.count + replies.count;
      if (count) {
        await tx.post.updateMany({ where: { id: post.id, commentCount: { gte: count } }, data: { commentCount: { decrement: count } } });
      }
      return count;
    });
    return { id: comment.id, deleted: true, removed };
  }

  // ── Reactions ─────────────────────────────────────────────────────────────────

  async toggleReaction(tenantId: string, userId: string, postId: string, dto: any, roles: string[] = []) {
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    const viewer: Viewer = {
      userId, accountId: account.id, isVerified: account.isVerified, roles, blockedAccountIds: await this.blockedAccountIdsOf(userId),
    };
    const post = await this.findVisiblePost(viewer, postId);

    // Accept dto as object, string, or undefined; also accept `reaction` alias for `type`
    const reactionType: string = (typeof dto === 'string' ? dto : (dto?.type ?? dto?.reaction)) ?? 'LIKE';
    const counter = reactionType === 'LIKE' ? 'likeCount' : reactionType === 'SHARE' ? 'shareCount' : null;
    const existing = await this.prisma.reaction.findFirst({ where: { postId: post.id, accountId: account.id, type: reactionType } });
    const desired: boolean = typeof dto?.active === 'boolean' ? dto.active : !existing;

    let toggled: boolean;
    if (!desired) {
      const removed = await this.prisma.reaction.deleteMany({ where: { postId: post.id, accountId: account.id, type: reactionType } });
      if (removed.count && counter) {
        await this.prisma.post.updateMany({ where: { id: post.id, [counter]: { gt: 0 } }, data: { [counter]: { decrement: 1 } } });
      }
      toggled = false;
    } else {
      assertNotSuspended(account);
      // A double click may race this request; skipDuplicates leaves the reaction in place,
      // which is the requested state, and only the insert that happened moves the counter.
      const created = await this.prisma.reaction.createMany({
        data: [{ postId: post.id, accountId: account.id, type: reactionType }],
        skipDuplicates: true,
      });
      if (created.count && counter) await this.prisma.post.update({ where: { id: post.id }, data: { [counter]: { increment: 1 } } });
      toggled = true;

      if (reactionType === 'LIKE' || reactionType === 'SHARE') {
        const recipientUserId = await this.accountUserId(post.authorId);
        // Like/unlike/like must not stack notifications: one unread one per actor and post.
        const pending = recipientUserId
          ? await this.prisma.notification.findFirst({
              where: { recipientId: recipientUserId, actorId: userId, type: 'POST_REACTION', readAt: null, data: { path: ['postId'], equals: post.id } },
              select: { id: true },
            })
          : null;
        if (recipientUserId && !pending) {
          await this.notify({
            tenantId, recipientUserId, actorUserId: userId, type: 'POST_REACTION',
            title: reactionType === 'LIKE' ? `${account.displayName} liked your post` : `${account.displayName} shared your post`,
            link: `/social?post=${post.id}`,
            data: { postId: post.id, type: reactionType },
          });
        }
      }
    }

    const likeCount = await this.prisma.reaction.count({ where: { postId: post.id, type: 'LIKE' } });
    const likedByMe =
      reactionType === 'LIKE'
        ? toggled
        : !!(await this.prisma.reaction.findFirst({ where: { postId: post.id, accountId: account.id, type: 'LIKE' }, select: { id: true } }));
    return { toggled, type: reactionType, likeCount, likedByMe };
  }

  async getReactions(tenantId: string, postId: string) {
    const post = await this.prisma.post.findFirst({ where: { id: postId, deletedAt: null } });
    if (!post) throw new NotFoundException(`Post ${postId} not found`);
    return this.prisma.reaction.findMany({ where: { postId }, orderBy: { createdAt: 'desc' } });
  }

  // ── Follow ────────────────────────────────────────────────────────────────────

  async toggleFollow(tenantId: string, userId: string, targetAccountId: string, desiredState?: boolean) {
    const followerAccount = await this.getOrCreateSocialAccount(userId, tenantId);
    const targetId = requireId(targetAccountId, 'Account');
    if (followerAccount.id === targetId) throw new BadRequestException('Cannot follow yourself');
    const target = await this.prisma.socialAccount.findFirst({ where: { id: targetId, isSuspended: false } });
    if (!target) throw new NotFoundException(`Account ${targetId} not found`);

    const existing = await this.prisma.follow.findUnique({
      where: { followerId_followedId: { followerId: followerAccount.id, followedId: target.id } },
    });
    const desired = typeof desiredState === 'boolean' ? desiredState : !existing;
    let following: boolean;
    if (!desired) {
      const removed = await this.prisma.follow.deleteMany({ where: { followerId: followerAccount.id, followedId: target.id } });
      if (removed.count) {
        await this.prisma.socialAccount.updateMany({ where: { id: followerAccount.id, followingCount: { gt: 0 } }, data: { followingCount: { decrement: 1 } } });
        await this.prisma.socialAccount.updateMany({ where: { id: target.id, followerCount: { gt: 0 } }, data: { followerCount: { decrement: 1 } } });
      }
      following = false;
    } else {
      assertNotSuspended(followerAccount);
      const created = await this.prisma.follow.createMany({
        data: [{ followerId: followerAccount.id, followedId: target.id }],
        skipDuplicates: true,
      });
      if (created.count) {
        await this.prisma.socialAccount.update({ where: { id: followerAccount.id }, data: { followingCount: { increment: 1 } } });
        await this.prisma.socialAccount.update({ where: { id: target.id }, data: { followerCount: { increment: 1 } } });
        await this.notify({
          tenantId, recipientUserId: target.userId, actorUserId: userId, type: 'FOLLOW',
          title: `${followerAccount.displayName} started following you`, link: '/social', data: { followerAccountId: followerAccount.id },
        });
      }
      following = true;
    }
    const followerCount = await this.prisma.follow.count({ where: { followedId: target.id } });
    return { following, followerCount };
  }

  // ── Accounts ──────────────────────────────────────────────────────────────────

  async getAccount(id: string) {
    const account = await this.prisma.socialAccount.findFirst({ where: { id } });
    if (!account) throw new NotFoundException(`Account ${id} not found`);
    return account;
  }

  async getMyAccount(tenantId: string, userId: string) {
    await this.getOrCreateSocialAccount(userId, tenantId);
    const account = await this.prisma.socialAccount.findFirst({ where: { userId } });
    if (!account) return null;
    // Live counts (never the denormalised columns) under the names the UI reads.
    const [posts, followers, following] = await Promise.all([
      this.prisma.post.count({ where: { authorId: account.id, deletedAt: null } }),
      this.prisma.follow.count({ where: { followedId: account.id } }),
      this.prisma.follow.count({ where: { followerId: account.id } }),
    ]);
    return { ...account, _count: { posts, followers, following } };
  }

  // Alias for controller
  getOrCreateAccount(tenantId: string, userId: string) {
    return this.getMyAccount(tenantId, userId);
  }

  async updateMyAccount(tenantId: string, userId: string, dto: any) {
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    // Only what this edit changes: a word blocked later does not lock the rest of the profile.
    const changed = (key: 'displayName' | 'headline' | 'bio' | 'city') => (dto[key] && dto[key] !== account[key] ? [dto[key]] : []);
    const newInterests = (dto.travelInterests ?? []).filter((t: string) => !account.travelInterests.includes(t));
    await this.contentFilter.assertAllowed(...changed('displayName'), ...changed('bio'), ...changed('city'), ...changed('headline'), ...newInterests);
    const data: any = {};
    if (dto.displayName !== undefined) data.displayName = dto.displayName;
    if (dto.headline !== undefined) data.headline = dto.headline?.trim() || null;
    if (dto.bio !== undefined) data.bio = dto.bio;
    if (dto.avatarUrl !== undefined) data.avatarUrl = dto.avatarUrl;
    if (dto.coverUrl !== undefined) data.coverUrl = dto.coverUrl;
    if (dto.privacyDefault !== undefined) data.privacyDefault = dto.privacyDefault;
    // Extended traveler profile fields
    if (dto.phone !== undefined) data.phone = dto.phone;
    if (dto.nationality !== undefined) data.nationality = dto.nationality;
    if (dto.city !== undefined) data.city = dto.city;
    if (dto.travelInterests !== undefined) data.travelInterests = dto.travelInterests;
    if (dto.preferredDateFrom !== undefined) data.preferredDateFrom = dto.preferredDateFrom ? new Date(dto.preferredDateFrom) : null;
    if (dto.preferredDateTo !== undefined) data.preferredDateTo = dto.preferredDateTo ? new Date(dto.preferredDateTo) : null;
    if (dto.profileVisibility !== undefined) data.profileVisibility = String(dto.profileVisibility).toUpperCase();
    if (dto.contactVisibility !== undefined) data.contactVisibility = String(dto.contactVisibility).toUpperCase();
    return this.prisma.socialAccount.update({ where: { id: account.id }, data });
  }

  // Alias for controller
  updateAccount = this.updateMyAccount.bind(this);

  // ── Saved posts (bookmarks) ─────────────────────────────────────────
  async toggleSavePost(tenantId: string, userId: string, postId: string, roles: string[] = [], desiredState?: boolean) {
    postId = requireId(postId, 'Post');
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    const existing = await this.prisma.savedPost.findUnique({ where: { accountId_postId: { accountId: account.id, postId } } });
    const desired = typeof desiredState === 'boolean' ? desiredState : !existing;
    let saved: boolean;
    if (!desired) {
      // Un-saving is always allowed, even for a post that has since become invisible.
      const removed = await this.prisma.savedPost.deleteMany({ where: { accountId: account.id, postId } });
      if (removed.count) {
        await this.prisma.post.updateMany({ where: { id: postId, saveCount: { gt: 0 } }, data: { saveCount: { decrement: 1 } } });
      }
      saved = false;
    } else {
      // Saving requires the post to exist and be visible.
      const viewer: Viewer = {
        userId, accountId: account.id, isVerified: account.isVerified, roles, blockedAccountIds: await this.blockedAccountIdsOf(userId),
      };
      await this.findVisiblePost(viewer, postId);
      const created = await this.prisma.savedPost.createMany({ data: [{ accountId: account.id, postId }], skipDuplicates: true });
      if (created.count) await this.prisma.post.update({ where: { id: postId }, data: { saveCount: { increment: 1 } } });
      saved = true;
    }
    return { saved, saveCount: await this.prisma.savedPost.count({ where: { postId } }) };
  }

  /** Newest save first, one page at a time. */
  async listSavedPosts(tenantId: string, userId: string, roles: string[] = [], query: Page = {}) {
    const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(query.limit)) || 50));
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    const viewer: Viewer = {
      userId, accountId: account.id, isVerified: !!account.isVerified, roles: roles ?? [],
      blockedAccountIds: await this.blockedAccountIdsOf(userId),
    };
    const followed = await this.followedAuthorIds(viewer);
    // hide saved posts that were since deleted, moderated away or restricted
    const where: Prisma.SavedPostWhereInput = { accountId: account.id, post: this.visiblePostsWhere(viewer, followed) };
    const [items, total] = await Promise.all([
      this.prisma.savedPost.findMany({
        where,
        orderBy: [{ savedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { post: { include: this.postInclude(viewer) } },
      }),
      this.prisma.savedPost.count({ where }),
    ]);
    const posts = await this.presentPosts(items.map((s) => s.post), viewer);
    return {
      items: posts.map((p, i) => ({ ...p, savedAt: items[i].savedAt })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ── Discover ─────────────────────────────────────────────────────────
  async discoverPeople(tenantId: string, userId: string, params: { limit?: number; search?: string } = {}) {
    const limit = Math.min(50, Math.max(1, Number(params.limit ?? 12)));
    const me = await this.getOrCreateSocialAccount(userId, tenantId);
    const where: Prisma.SocialAccountWhereInput = {
      id: { not: me.id },
      isSuspended: false,
      profileVisibility: { in: ['PUBLIC', 'CONNECTIONS'] },
      user: { blocksReceived: { none: { blockerUserId: userId } } },
    };
    if (params.search) {
      where.OR = [
        { displayName: { contains: params.search, mode: 'insensitive' } },
        // A city is only a match for people whose profile everyone may see.
        { profileVisibility: 'PUBLIC', city: { contains: params.search, mode: 'insensitive' } },
      ];
    }
    const people = await this.prisma.socialAccount.findMany({
      where,
      take: limit,
      orderBy: [{ followerCount: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true, userId: true, type: true, displayName: true, headline: true, bio: true, avatarUrl: true, profileVisibility: true,
        city: true, nationality: true, travelInterests: true, isVerified: true,
        followerCount: true, postCount: true,
      },
    });
    const ids = people.map((p) => p.id);
    const userIds = people.map((p) => p.userId);
    const [follows, followerCounts, connections] = await Promise.all([
      this.prisma.follow.findMany({ where: { followerId: me.id, followedId: { in: ids } }, select: { followedId: true } }),
      this.prisma.follow.groupBy({ by: ['followedId'], where: { followedId: { in: ids } }, _count: { _all: true } }),
      this.prisma.connection.findMany({
        where: {
          OR: [
            { requesterId: userId, recipientId: { in: userIds } },
            { recipientId: userId, requesterId: { in: userIds } },
          ],
        },
        select: { id: true, requesterId: true, recipientId: true, status: true },
      }),
    ]);
    const followedIds = new Set(follows.map((f) => f.followedId));
    return people.map(({ profileVisibility, ...p }) => {
      const c = connections.find((x) => x.requesterId === p.userId || x.recipientId === p.userId);
      // "My connections" keeps the person findable by name; the profile itself is for connections.
      const profileHidden = profileVisibility !== 'PUBLIC' && c?.status !== 'ACCEPTED';
      return {
        ...p,
        ...(profileHidden ? { headline: null, bio: null, city: null, nationality: null, travelInterests: [] } : {}),
        // live follower count (the column may be stale)
        followerCount: followerCounts.find((g) => g.followedId === p.id)?._count._all ?? 0,
        isFollowing: followedIds.has(p.id),
        // A block is reported as "no connection possible" without saying who blocked whom.
        connection: c
          ? c.status === 'BLOCKED'
            ? { status: 'UNAVAILABLE' }
            : { status: c.status, direction: c.requesterId === userId ? 'OUTGOING' : 'INCOMING', connectionId: c.id }
          : { status: 'NONE' },
      };
    });
  }

  async discoverGroups(params: { limit?: number; search?: string } = {}) {
    const limit = Math.min(50, Math.max(1, Number(params.limit ?? 12)));
    const where: Prisma.TripGroupWhereInput = { visibility: 'PUBLIC', ...(await openOrganizationGroupsWhere(this.prisma)) };
    if (params.search) where.name = { contains: params.search, mode: 'insensitive' };
    return this.prisma.tripGroup.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: PUBLIC_GROUP_SELECT,
    });
  }

  private trending?: { expiresAt: number; ids: Promise<string[]> };

  /**
   * Ids of the most engaged public posts, ranked once a minute for everyone. Totalling every
   * reaction and comment per visit is too slow on a large feed, and ordering by relation counts
   * through the ORM does not finish on one.
   */
  private trendingRanking(): Promise<string[]> {
    if (this.trending && this.trending.expiresAt > Date.now()) return this.trending.ids;
    const ids = this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id
        FROM social.posts p
        JOIN social.social_accounts a ON a.id = p.author_id AND NOT a.is_suspended
        LEFT JOIN (SELECT post_id, count(*) AS n FROM social.reactions WHERE post_id IS NOT NULL GROUP BY post_id) r ON r.post_id = p.id
        LEFT JOIN (SELECT post_id, count(*) AS n FROM social.comments GROUP BY post_id) c ON c.post_id = p.id
       WHERE p.deleted_at IS NULL
         AND p.visibility = 'PUBLIC'
         AND p.moderation_status::text <> ALL (${[...HIDDEN_MODERATION]})
       ORDER BY coalesce(r.n, 0) DESC, coalesce(c.n, 0) DESC, p.created_at DESC, p.id
       LIMIT ${TRENDING_CANDIDATES}`.then((rows) => rows.map((row) => row.id));
    const entry = { expiresAt: Date.now() + TRENDING_TTL_MS, ids };
    this.trending = entry;
    // A failed ranking is not kept: the next visit tries again.
    ids.catch(() => { if (this.trending === entry) this.trending = undefined; });
    return ids;
  }

  /** Public posts with the most engagement (reactions, then comments). */
  async trendingPosts(limit = 10, userId?: string, roles: string[] = []) {
    const take = Math.min(50, Math.max(1, Number(limit) || 10));
    const viewer = await this.getViewer(userId ?? '', roles);
    const ranked = await this.trendingRanking();
    // The ranking is shared and may be a minute old; what this viewer may see is checked now.
    const visible = await this.prisma.post.findMany({
      where: { AND: [{ id: { in: ranked } }, this.visiblePostsWhere(viewer, [], { publicOnly: true })] },
      select: { id: true },
    });
    const allowed = new Set(visible.map((p) => p.id));
    const order = ranked.filter((id) => allowed.has(id)).slice(0, take);
    const posts = await this.prisma.post.findMany({ where: { id: { in: order } }, include: this.postInclude(viewer) });
    const byId = new Map(posts.map((p) => [p.id, p]));
    return this.presentPosts(order.flatMap((id) => byId.get(id) ?? []), viewer);
  }

  // ── Messaging ───────────────────────────────────────────────────────────

  /** True when either user has blocked the other through POST /social/blocks. */
  private async userBlockBetween(userId: string, otherUserIds: string[]) {
    if (!otherUserIds.length) return false;
    const block = await this.prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerUserId: userId, blockedUserId: { in: otherUserIds } },
          { blockedUserId: userId, blockerUserId: { in: otherUserIds } },
        ],
      },
      select: { createdAt: true },
    });
    return !!block;
  }

  /** True when either user has blocked the other: a user block, or a BLOCKED connection, in either direction. */
  private async blockedBetween(userId: string, otherUserIds: string[]) {
    if (!otherUserIds.length) return false;
    if (await this.userBlockBetween(userId, otherUserIds)) return true;
    const block = await this.prisma.connection.findFirst({
      where: {
        status: 'BLOCKED',
        OR: [
          { requesterId: userId, recipientId: { in: otherUserIds } },
          { recipientId: userId, requesterId: { in: otherUserIds } },
        ],
      },
      select: { id: true },
    });
    return !!block;
  }

  /** Conversations the current user participates in, most recent activity first. */
  async listConversations(tenantId: string, userId: string) {
    const account = await this.getOrCreateSocialAccount(userId, tenantId);
    const blocked = await this.blockedAccountIdsOf(userId);
    // participants is a JSON array of social-account ids; containment is evaluated in
    // the database, so no conversation is missed however many others exist.
    const all = await this.prisma.conversation.findMany({
      where: { participants: { array_contains: [account.id] } },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: 100,
    });
    // A conversation whose other members are all blocked leaves the blocker's inbox.
    const mine = all.filter((c) => {
      const others = (c.participants as string[]).filter((id) => id !== account.id);
      return !others.length || others.some((id) => !blocked.includes(id));
    });
    const otherIds = [...new Set(mine.flatMap((c) => (c.participants as string[]).filter((id) => id !== account.id)))];
    const others = otherIds.length
      ? await this.prisma.socialAccount.findMany({
          where: { id: { in: otherIds } },
          select: { id: true, displayName: true, avatarUrl: true, userId: true },
        })
      : [];
    // The newest visible message of every listed conversation, in one query.
    const newest = mine.length
      ? await this.prisma.$queryRaw<{ conversationId: string; id: string; body: string; createdAt: Date; senderId: string }[]>`
          SELECT c.id AS "conversationId", m.id, m.body, m.created_at AS "createdAt", m.sender_id AS "senderId"
            FROM unnest(${mine.map((c) => c.id)}::uuid[]) AS c(id)
           CROSS JOIN LATERAL (
             SELECT id, body, created_at, sender_id
               FROM social.messages
              WHERE conversation_id = c.id AND deleted_at IS NULL AND NOT (sender_id = ANY(${blocked}::uuid[]))
              ORDER BY created_at DESC
              LIMIT 1
           ) m`
      : [];
    const latestByConversation = new Map(newest.map(({ conversationId, ...m }) => [conversationId, m]));
    const items = mine.map((c) => {
      const ps = (c.participants as string[]).filter((id) => id !== account.id);
      const latest = latestByConversation.get(c.id);
      const members = others.filter((o) => ps.includes(o.id));
      return {
        id: c.id,
        type: c.type,
        name: c.name,
        lastMessageAt: c.lastMessageAt,
        createdAt: c.createdAt,
        other: members[0] ?? null,
        others: members,
        latest: latest ? { ...latest, isMine: latest.senderId === account.id } : null,
      };
    });
    return { items, total: items.length };
  }

  /** Start (or reuse) a DM thread between current user and recipient (by user id). */
  async openConversation(tenantId: string, userId: string, recipientUserId: string) {
    recipientUserId = requireId(recipientUserId, 'Recipient');
    if (userId === recipientUserId) throw new BadRequestException('Cannot DM yourself');
    // The recipient must be an existing, usable account with no block between the two users.
    const recipient = await this.prisma.user.findFirst({
      where: { id: recipientUserId, deletedAt: null, status: { notIn: ['INACTIVE', 'LOCKED'] } },
      select: { id: true },
    });
    if (!recipient) throw new NotFoundException('Recipient not found');
    if (await this.userBlockBetween(userId, [recipient.id])) throw blockedError();
    // A legacy BLOCKED connection keeps its neutral 404.
    if (await this.blockedBetween(userId, [recipient.id])) throw new NotFoundException('Recipient not found');
    const me = await this.getOrCreateSocialAccount(userId, tenantId);
    assertNotSuspended(me);
    const other = await this.getOrCreateSocialAccount(recipient.id);
    if (other.isSuspended) throw new NotFoundException('Recipient not found');

    const pair = [me.id, other.id].sort();
    const candidates = await this.prisma.conversation.findMany({
      where: { type: 'DM', participants: { array_contains: pair } },
      orderBy: { createdAt: 'asc' },
    });
    const found = candidates.find((c) => Array.isArray(c.participants) && (c.participants as string[]).length === 2);
    const conversation = found ?? (await this.prisma.conversation.create({ data: { type: 'DM', participants: pair } }));
    return {
      ...conversation,
      other: { id: other.id, displayName: other.displayName, avatarUrl: other.avatarUrl, userId: other.userId },
    };
  }

  /** A conversation the caller takes part in; non-participants get the 404 of an unknown id. */
  private async participantConversation(userId: string, conversationId: string) {
    const account = await this.getOrCreateSocialAccount(userId);
    const conv = await this.prisma.conversation.findUnique({ where: { id: requireId(conversationId, 'Conversation') } });
    const ps = conv && Array.isArray(conv.participants) ? (conv.participants as string[]) : [];
    if (!conv || !ps.includes(account.id)) throw new NotFoundException('Conversation not found');
    return { account, conv, participants: ps };
  }

  async listMessages(tenantId: string, userId: string, conversationId: string, params: Page) {
    const { account, conv } = await this.participantConversation(userId, conversationId);
    const page = Math.max(1, Number(params.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(params.limit ?? 50)));
    const blocked = await this.blockedAccountIdsOf(userId);
    const visible: Prisma.MessageWhereInput = {
      conversationId: conv.id,
      deletedAt: null,
      ...(blocked.length ? { senderId: { notIn: blocked } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.message.findMany({
        where: visible,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { sender: { select: SENDER_SELECT } },
      }),
      this.prisma.message.count({ where: visible }),
    ]);
    // Reading the conversation settles its message notifications.
    await this.prisma.notification.updateMany({
      where: { recipientId: userId, type: 'MESSAGE', readAt: null, data: { path: ['conversationId'], equals: conv.id } },
      data: { readAt: new Date() },
    });
    return {
      items: items.reverse().map((m) => ({ ...m, isMine: m.senderId === account.id })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async sendMessage(tenantId: string, userId: string, conversationId: string, body: string) {
    const text = String(body ?? '').trim();
    if (!text) throw new BadRequestException('Message body is required');
    const { account, conv, participants } = await this.participantConversation(userId, conversationId);
    assertNotSuspended(account);

    const otherAccountIds = participants.filter((id) => id !== account.id);
    const others = otherAccountIds.length
      ? await this.prisma.socialAccount.findMany({ where: { id: { in: otherAccountIds } }, select: { userId: true } })
      : [];
    if (await this.blockedBetween(userId, others.map((o) => o.userId))) throw blockedError();

    const msg = await this.prisma.message.create({
      data: { conversationId: conv.id, senderId: account.id, body: text },
      include: { sender: { select: SENDER_SELECT } },
    });
    await this.prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: msg.createdAt } });

    for (const o of others) {
      const notice = {
        title: `New message from ${account.displayName}`, body: text.slice(0, 140),
        data: { conversationId: conv.id, messageId: msg.id },
      };
      // A conversation has one unread notice, which shows the latest message.
      const shown = await this.prisma.notification
        .updateMany({
          where: { recipientId: o.userId, actorId: userId, type: 'MESSAGE', readAt: null, data: { path: ['conversationId'], equals: conv.id } },
          data: { ...notice, title: notice.title.slice(0, 200), createdAt: new Date() },
        })
        .catch(() => ({ count: 0 }));
      if (!shown.count) {
        await this.notify({ tenantId, recipientUserId: o.userId, actorUserId: userId, type: 'MESSAGE', link: `/messages?c=${conv.id}`, ...notice });
      }
    }
    return { ...msg, isMine: true };
  }

  // ── Safety: blocks (Google Play User Generated Content policy) ──────────────

  /**
   * Blocks a user by user id. The blocked user's posts, comments and messages are
   * hidden from the blocker, and direct messages between the two answer 403 BLOCKED.
   * Only users with a community (social) presence can be blocked: any other id gets
   * the 404 of an unknown one, so the endpoint cannot probe other organizations' staff.
   */
  async blockUser(userId: string, targetUserId: string) {
    const id = requireId(targetUserId, 'User');
    if (id === userId) throw new BadRequestException('You cannot block yourself');
    const target = await this.prisma.socialAccount.findFirst({
      where: { userId: id, user: { deletedAt: null } },
      select: { userId: true, displayName: true, avatarUrl: true },
    });
    if (!target) throw new NotFoundException('User not found');
    // Idempotent: blocking again keeps the first block and its date.
    await this.prisma.userBlock.createMany({ data: [{ blockerUserId: userId, blockedUserId: id }], skipDuplicates: true });
    const row = await this.prisma.userBlock.findUniqueOrThrow({
      where: { blockerUserId_blockedUserId: { blockerUserId: userId, blockedUserId: id } },
    });
    return { userId: id, displayName: target.displayName, avatarUrl: target.avatarUrl, blockedAt: row.createdAt };
  }

  /** Lifts a block; lifting one that does not exist is not an error. */
  async unblockUser(userId: string, targetUserId: string) {
    const id = requireId(targetUserId, 'User');
    await this.prisma.userBlock.deleteMany({ where: { blockerUserId: userId, blockedUserId: id } });
    return { userId: id, blocked: false };
  }

  /** The caller's own block list, most recent first: a plain array, as the web and mobile clients read it. */
  async listBlocks(userId: string) {
    const rows = await this.prisma.userBlock.findMany({
      where: { blockerUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const accounts = rows.length
      ? await this.prisma.socialAccount.findMany({
          where: { userId: { in: rows.map((r) => r.blockedUserId) } },
          select: { userId: true, displayName: true, avatarUrl: true },
        })
      : [];
    return rows.map((r) => {
      const a = accounts.find((x) => x.userId === r.blockedUserId);
      return { userId: r.blockedUserId, displayName: a?.displayName ?? 'Member', avatarUrl: a?.avatarUrl ?? null, blockedAt: r.createdAt };
    });
  }

  // ── Safety: reports ────────────────────────────────────────────────────────

  private presentReport(r: any) {
    return {
      id: r.id,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      note: r.note ?? null,
      status: r.status,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt ?? null,
    };
  }

  /**
   * Who wrote the reported target. The reporter must be able to see it; anything
   * else (unknown id, another organization's role-targeted post, a conversation
   * the reporter is not in) gets the same 404 as an unknown id. Blocks are ignored
   * here so a user can still report someone they have blocked.
   */
  private async reportTargetOwner(userId: string, type: ReportTargetType, targetId: string, roles: string[], groupAccess: GroupAccess) {
    switch (type) {
      case 'post': {
        const viewer = { ...(await this.getViewer(userId, roles)), blockedAccountIds: [] };
        const post = await this.findVisiblePost(viewer, targetId);
        return this.accountUserId(post.authorId);
      }
      case 'comment': {
        const viewer = { ...(await this.getViewer(userId, roles)), blockedAccountIds: [] };
        const comment = await this.prisma.comment.findFirst({
          where: { AND: [{ id: targetId }, this.visibleCommentsWhere(viewer)] },
          select: { postId: true, authorId: true },
        });
        if (!comment) throw new NotFoundException('Comment not found');
        try {
          await this.findVisiblePost(viewer, comment.postId);
        } catch {
          throw new NotFoundException('Comment not found');
        }
        return this.accountUserId(comment.authorId);
      }
      case 'message': {
        const msg = await this.prisma.message.findFirst({
          where: { id: targetId, deletedAt: null },
          select: { conversationId: true, senderId: true },
        });
        if (!msg) throw new NotFoundException('Message not found');
        try {
          await this.participantConversation(userId, msg.conversationId);
        } catch {
          throw new NotFoundException('Message not found');
        }
        return this.accountUserId(msg.senderId);
      }
      case 'user': {
        const account = await this.prisma.socialAccount.findFirst({
          where: { userId: targetId, user: { deletedAt: null } },
          select: { userId: true },
        });
        if (!account) throw new NotFoundException('User not found');
        return account.userId;
      }
      case 'group_post':
      case 'group_comment':
        return this.groups.reportableAuthor(groupAccess, type, targetId);
      default:
        throw new BadRequestException('Unknown report target type');
    }
  }

  /** Files a report. One open report per reporter and target: a repeat returns the open one. */
  async createReport(
    userId: string,
    dto: { targetType: ReportTargetType; targetId: string; reason: string; note?: string },
    roles: string[],
    groupAccess: GroupAccess,
  ) {
    const targetId = requireId(dto.targetId, 'Target');
    const targetUserId = (await this.reportTargetOwner(userId, dto.targetType, targetId, roles, groupAccess)) ?? null;
    if (targetUserId === userId) throw new BadRequestException('You cannot report yourself or your own content');

    const key = { reporterUserId: userId, targetType: dto.targetType, targetId, openKey: OPEN_KEY };
    const existing = await this.prisma.contentReport.findFirst({ where: key });
    if (existing) return this.presentReport(existing);
    try {
      const created = await this.prisma.contentReport.create({
        data: { ...key, targetUserId, reason: dto.reason, note: dto.note?.trim() || null },
      });
      await this.alertModerators(created.id);
      return this.presentReport(created);
    } catch (e) {
      // Two identical reports raced: the unique index kept one; return it.
      if ((e as { code?: string })?.code === 'P2002') {
        const winner = await this.prisma.contentReport.findFirst({ where: key });
        if (winner) return this.presentReport(winner);
      }
      throw e;
    }
  }

  /**
   * Tells every platform administrator that a report is waiting. One unread alert each,
   * however many reports arrive, so filing reports cannot flood them; once it is read, the
   * next report raises a new one. It names neither the reporter nor the content.
   * Best-effort: the report is already stored.
   */
  private async alertModerators(reportId: string) {
    try {
      const moderators = await this.prisma.user.findMany({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          tenant: { type: 'PLATFORM' },
          userRoles: {
            some: {
              role: { name: 'SUPER_ADMIN', tenantId: null },
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
          },
        },
        select: { id: true },
      });
      const alerted = await this.prisma.notification.findMany({
        where: {
          recipientId: { in: moderators.map((m) => m.id) },
          type: 'SYSTEM',
          readAt: null,
          data: { path: ['kind'], equals: REPORT_ALERT_KIND },
        },
        select: { recipientId: true },
      });
      const waiting = new Set(alerted.map((n) => n.recipientId));
      for (const m of moderators) {
        if (waiting.has(m.id)) continue;
        await this.notify({
          recipientUserId: m.id, type: 'SYSTEM', title: 'New content report',
          body: 'Someone reported content or a person. Open the report queue to review it.',
          link: REPORT_QUEUE_LINK, data: { kind: REPORT_ALERT_KIND, reportId },
        });
      }
    } catch (e) {
      this.logger.warn(`moderator alert for report ${reportId} failed: ${(e as Error).message}`);
    }
  }

  /** Platform moderation queue (platform:user:manage), newest first, with a short preview of each target. */
  async listReports(query: { status?: string; page?: number; limit?: number }) {
    const page = Math.max(1, Number(query?.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query?.limit ?? 20)));
    const where: Prisma.ContentReportWhereInput = query?.status ? { status: query.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.contentReport.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { reporter: { select: { id: true, firstName: true, lastName: true } } },
      }),
      this.prisma.contentReport.count({ where }),
    ]);
    const idsOf = (t: ReportTargetType) => rows.filter((r) => r.targetType === t).map((r) => r.targetId);
    const userIds = [...new Set(rows.map((r) => r.targetUserId).filter((x): x is string => !!x))];
    const [posts, comments, messages, accounts, groupPosts, groupComments, users] = await Promise.all([
      this.prisma.post.findMany({ where: { id: { in: idsOf('post') } }, select: { id: true, body: true, editedAt: true, moderationStatus: true, deletedAt: true } }),
      this.prisma.comment.findMany({ where: { id: { in: idsOf('comment') } }, select: { id: true, body: true, editedAt: true, moderationStatus: true, deletedAt: true } }),
      this.prisma.message.findMany({ where: { id: { in: idsOf('message') } }, select: { id: true, body: true, deletedAt: true } }),
      this.prisma.socialAccount.findMany({ where: { userId: { in: userIds } }, select: { userId: true, displayName: true, isSuspended: true } }),
      this.prisma.groupPost.findMany({ where: { id: { in: idsOf('group_post') } }, select: { id: true, body: true, hiddenAt: true } }),
      this.prisma.groupPostComment.findMany({ where: { id: { in: idsOf('group_comment') } }, select: { id: true, body: true, hiddenAt: true } }),
      this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true } }),
    ]);
    // Group members may have no community account, so their name comes from the user record.
    const targetUser = (id: string | null) => {
      const account = accounts.find((a) => a.userId === id);
      if (account) return account;
      const user = users.find((u) => u.id === id);
      return user
        ? { userId: user.id, displayName: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || 'Member', isSuspended: false }
        : null;
    };
    const preview = (r: (typeof rows)[number]) => {
      const excerpt = (body?: string | null) => (body ?? '').slice(0, 280);
      // The queue shows the current text, so say when it is no longer the text that was reported.
      const changed = (editedAt: Date | null) => !!editedAt && editedAt > r.createdAt;
      if (r.targetType === 'post') {
        const p = posts.find((x) => x.id === r.targetId);
        return p ? { excerpt: excerpt(p.body), hidden: !!p.deletedAt || p.moderationStatus === 'REJECTED', editedAfterReport: changed(p.editedAt) } : null;
      }
      if (r.targetType === 'comment') {
        const c = comments.find((x) => x.id === r.targetId);
        return c ? { excerpt: excerpt(c.body), hidden: !!c.deletedAt || c.moderationStatus === 'REJECTED', editedAfterReport: changed(c.editedAt) } : null;
      }
      if (r.targetType === 'message') {
        const m = messages.find((x) => x.id === r.targetId);
        return m ? { excerpt: excerpt(m.body), hidden: !!m.deletedAt } : null;
      }
      if (r.targetType === 'group_post' || r.targetType === 'group_comment') {
        const g = (r.targetType === 'group_post' ? groupPosts : groupComments).find((x) => x.id === r.targetId);
        return g ? { excerpt: excerpt(g.body), hidden: !!g.hiddenAt } : null;
      }
      const a = accounts.find((x) => x.userId === r.targetId);
      return a ? { excerpt: a.displayName, hidden: a.isSuspended } : null;
    };
    const items = rows.map((r) => ({
      ...this.presentReport(r),
      reporter: r.reporter,
      targetUser: targetUser(r.targetUserId),
      target: preview(r),
      targetHidden: r.targetHidden,
      resolvedBy: r.resolvedBy ?? null,
    }));
    return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /**
   * Resolves an open report as actioned or dismissed. `hideTarget` (actioned only)
   * removes the target from everyone: post or comment REJECTED, message deleted,
   * group post or comment hidden,
   * user's social account suspended (their posts and comments disappear for others and
   * they can no longer post, comment, react, follow, connect or message). Hiding also settles every other open report
   * of the same target.
   */
  async resolveReport(moderator: Moderator, reportId: string, dto: { status: 'actioned' | 'dismissed'; hideTarget?: boolean }) {
    const id = requireId(reportId, 'Report');
    const adminUserId = moderator.sub;
    if (dto.hideTarget && dto.status !== 'actioned') throw new BadRequestException('Only an actioned report can hide its target');
    const report = await this.prisma.contentReport.findUnique({ where: { id } });
    if (!report) throw new NotFoundException('Report not found');
    const alreadyResolved = () =>
      new ConflictException({ code: 'REPORT_ALREADY_RESOLVED', message: 'This report has already been resolved' });
    if (report.status !== 'open') throw alreadyResolved();

    const hide = dto.status === 'actioned' && !!dto.hideTarget;
    const now = new Date();
    let reporters = [report.reporterUserId];
    await this.prisma.$transaction(async (tx) => {
      // Only an open row moves, so two moderators cannot both resolve the same report.
      const claimed = await tx.contentReport.updateMany({
        where: { id, status: 'open' },
        data: { status: dto.status, openKey: null, resolvedAt: now, resolvedBy: adminUserId, targetHidden: hide },
      });
      if (!claimed.count) throw alreadyResolved();
      if (!hide) return;
      switch (report.targetType) {
        case 'post':
          await tx.post.updateMany({
            where: { id: report.targetId },
            data: { moderationStatus: 'REJECTED', moderatedAt: now, moderatedBy: adminUserId, moderationNotes: `Report ${report.id}: ${report.reason}` },
          });
          break;
        case 'comment':
          await tx.comment.updateMany({ where: { id: report.targetId }, data: { moderationStatus: 'REJECTED' } });
          break;
        case 'message':
          await tx.message.updateMany({ where: { id: report.targetId, deletedAt: null }, data: { deletedAt: now } });
          // Its notice quotes it.
          await tx.notification.deleteMany({ where: { type: 'MESSAGE', data: { path: ['messageId'], equals: report.targetId } } });
          break;
        case 'user':
          await tx.socialAccount.updateMany({ where: { userId: report.targetId }, data: { isSuspended: true } });
          break;
        case 'group_post':
          await tx.groupPost.updateMany({ where: { id: report.targetId }, data: { hiddenAt: now } });
          break;
        case 'group_comment':
          await tx.groupPostComment.updateMany({ where: { id: report.targetId }, data: { hiddenAt: now } });
          break;
      }
      const others = { targetType: report.targetType, targetId: report.targetId, status: 'open' };
      reporters = [...new Set([...reporters, ...(await tx.contentReport.findMany({ where: others, select: { reporterUserId: true } })).map((r) => r.reporterUserId)])];
      await tx.contentReport.updateMany({
        where: others,
        data: { status: 'actioned', openKey: null, resolvedAt: now, resolvedBy: adminUserId, targetHidden: true },
      });
    });
    await this.auditReport(moderator, report, { status: 'open', targetHidden: false }, { status: dto.status, targetHidden: hide }, {
      decision: hide ? 'hide_target' : dto.status,
    });
    for (const reporter of reporters) {
      await this.notifications.notifyUser(reporter, {
        type: 'SYSTEM', title: 'We reviewed your report',
        body: dto.status === 'actioned' ? 'We took action on what you reported. Thank you for telling us.' : 'We did not find that it breaks our community rules. You can still block the person.',
      });
    }
    if (hide) await this.tellAuthor(report, true);
    return this.presentReport(await this.prisma.contentReport.findUniqueOrThrow({ where: { id } }));
  }

  /**
   * Undoes a removal or suspension made through a report: the post or comment is visible
   * again, the message is back, or the account is no longer suspended. The reports stay
   * actioned; `targetHidden` turns false on every report of that target. Content its
   * author deleted meanwhile stays deleted.
   */
  async restoreReport(moderator: Moderator, reportId: string, reason: string) {
    const id = requireId(reportId, 'Report');
    const report = await this.prisma.contentReport.findUnique({ where: { id } });
    if (!report) throw new NotFoundException('Report not found');
    const target = { targetType: report.targetType, targetId: report.targetId };
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Claims the undo: of two moderators restoring at once, the second finds nothing hidden.
      const claimed = report.targetHidden
        ? await tx.contentReport.updateMany({ where: { ...target, targetHidden: true }, data: { targetHidden: false } })
        : { count: 0 };
      if (!claimed.count) {
        throw new ConflictException({ code: 'NOTHING_TO_RESTORE', message: 'This report has no removal or suspension to undo' });
      }
      switch (report.targetType) {
        case 'post':
          await tx.post.updateMany({
            where: { id: report.targetId, moderationStatus: 'REJECTED' },
            data: { moderationStatus: 'APPROVED', moderatedAt: now, moderatedBy: moderator.sub, moderationNotes: `Restored (report ${report.id})` },
          });
          break;
        case 'comment':
          await tx.comment.updateMany({
            where: { id: report.targetId, moderationStatus: 'REJECTED' },
            data: { moderationStatus: 'APPROVED' },
          });
          break;
        case 'message':
          // People cannot delete messages, so a deleted reported message was removed by moderation.
          await tx.message.updateMany({ where: { id: report.targetId }, data: { deletedAt: null } });
          break;
        case 'user':
          await tx.socialAccount.updateMany({ where: { userId: report.targetId }, data: { isSuspended: false } });
          break;
        case 'group_post':
          await tx.groupPost.updateMany({ where: { id: report.targetId }, data: { hiddenAt: null } });
          break;
        case 'group_comment':
          await tx.groupPostComment.updateMany({ where: { id: report.targetId }, data: { hiddenAt: null } });
          break;
      }
    });
    await this.auditReport(moderator, report, { status: report.status, targetHidden: true }, { status: report.status, targetHidden: false }, {
      decision: 'restore_target', reason,
    });
    await this.tellAuthor(report, false);
    return this.presentReport(await this.prisma.contentReport.findUniqueOrThrow({ where: { id } }));
  }

  /** Tells the author what happened to their content or profile. It never says who reported it, or who decided. */
  private tellAuthor(report: { targetType: string; targetUserId: string | null }, removed: boolean) {
    const what = report.targetType === 'user' ? 'community profile' : report.targetType.replace('group_', '');
    const verb = report.targetType === 'user' ? (removed ? 'suspended' : 'active again') : removed ? 'removed' : 'visible again';
    return this.notifications.notifyUser(report.targetUserId, {
      type: 'SYSTEM', title: `Your ${what} ${removed ? 'was' : 'is'} ${verb}`,
      body: removed ? 'It was reported and breaks our community rules. Write to us if you think this is a mistake.' : 'We looked at it again and changed our decision.',
      link: removed ? '/contact' : undefined,
    });
  }

  /** Who decided what about a report. The reported content itself is never copied into the log. */
  private auditReport(
    moderator: Moderator,
    report: { id: string; targetType: string; targetId: string; targetUserId: string | null },
    beforeState: Record<string, unknown>,
    afterState: Record<string, unknown>,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.log({
      actorId: moderator.sub,
      actorEmail: moderator.email ?? undefined,
      action: 'UPDATE',
      namespace: 'social',
      resource: 'content_report',
      resourceId: report.id,
      beforeState,
      afterState,
      metadata: { ...metadata, targetType: report.targetType, targetId: report.targetId, targetUserId: report.targetUserId },
    });
  }
}
