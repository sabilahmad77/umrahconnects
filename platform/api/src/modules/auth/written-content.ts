import { Prisma } from '@prisma/client';

/**
 * Posts and comments of a deleted account, in the community and in trip groups.
 *
 * Everything is taken out of view at once. What a moderator still has to decide on is then kept,
 * out of view, until no open report concerns it: an open report about the person keeps it all, an
 * open report about a post or a comment keeps that post or that thread. The rest is deleted,
 * together with the answers other people wrote under it, as when an author deletes one post.
 */
type Db = Prisma.TransactionClient;

export interface WrittenContent {
  posts: number;
  comments: number;
  groupPosts: number;
  groupComments: number;
  polls: number;
}

const openReport = (type: string, id: Prisma.Sql) => Prisma.sql`
  EXISTS (SELECT 1 FROM social.content_reports r WHERE r.status = 'open' AND r.target_type = ${type} AND r.target_id = ${id})`;

/** Conditions on one kind of content (alias c): written by this person, and still under an open report. */
function rules(userId: string) {
  const person = Prisma.sql`${userId}::uuid`;
  const account = Prisma.sql`(SELECT a.id FROM social.social_accounts a WHERE a.user_id = ${person})`;
  const aboutPerson = openReport('user', person);
  return {
    posts: {
      mine: Prisma.sql`c.author_id = ${account}`,
      held: Prisma.sql`(${aboutPerson} OR ${openReport('post', Prisma.sql`c.id`)}
        OR EXISTS (SELECT 1 FROM social.post_reports o WHERE o.post_id = c.id AND o.resolved_at IS NULL)
        OR EXISTS (SELECT 1 FROM social.comments x JOIN social.content_reports r ON r.target_id = x.id
                    WHERE x.post_id = c.id AND r.target_type = 'comment' AND r.status = 'open'))`,
    },
    // Answers go with the comment they were written under.
    comments: {
      mine: Prisma.sql`(c.author_id = ${account} OR c.parent_id IN (SELECT m.id FROM social.comments m WHERE m.author_id = ${account}))`,
      held: Prisma.sql`(${aboutPerson} OR COALESCE(c.parent_id, c.id) IN (
        SELECT COALESCE(x.parent_id, x.id) FROM social.content_reports r JOIN social.comments x ON x.id = r.target_id
         WHERE r.target_type = 'comment' AND r.status = 'open'))`,
    },
    groupPosts: {
      mine: Prisma.sql`c.author_id = ${person}`,
      held: Prisma.sql`(${aboutPerson} OR ${openReport('group_post', Prisma.sql`c.id`)}
        OR EXISTS (SELECT 1 FROM plugin_group_ops.group_post_comments x JOIN social.content_reports r ON r.target_id = x.id
                    WHERE x.post_id = c.id AND r.target_type = 'group_comment' AND r.status = 'open'))`,
    },
    groupComments: {
      mine: Prisma.sql`c.author_id = ${person}`,
      held: Prisma.sql`(${aboutPerson} OR ${openReport('group_comment', Prisma.sql`c.id`)})`,
    },
    polls: { mine: Prisma.sql`c.author_id = ${person}`, held: aboutPerson },
  };
}

const TABLES = {
  posts: Prisma.sql`social.posts`,
  comments: Prisma.sql`social.comments`,
  groupPosts: Prisma.sql`plugin_group_ops.group_posts`,
  groupComments: Prisma.sql`plugin_group_ops.group_post_comments`,
  polls: Prisma.sql`plugin_group_ops.group_polls`,
};

/** What the person wrote that is still stored: what may go now, and how much an open report holds. */
export async function countWrittenContent(db: Db, userId: string): Promise<{ removable: WrittenContent; held: number }> {
  const removable = {} as WrittenContent;
  let held = 0;
  for (const [kind, { mine, held: isHeld }] of Object.entries(rules(userId)) as [keyof WrittenContent, ReturnType<typeof rules>['posts']][]) {
    const [row] = await db.$queryRaw<{ removable: number; held: number }[]>`
      SELECT count(*) FILTER (WHERE NOT ${isHeld})::int AS removable, count(*) FILTER (WHERE ${isHeld})::int AS held
        FROM ${TABLES[kind]} c WHERE ${mine}`;
    removable[kind] = row.removable;
    held += row.held;
  }
  return { removable, held };
}

/** Hides everything the person wrote and deletes what no open report concerns. Run it in a transaction. */
export async function removeWrittenContent(tx: Db, userId: string): Promise<{ removed: WrittenContent; held: number }> {
  const { posts, comments, groupPosts, groupComments, polls } = rules(userId);

  // Out of view first. The counters of other people's posts follow what readers can still see.
  await tx.$executeRaw`
    UPDATE social.posts p SET comment_count = GREATEST(0, p.comment_count - gone.n)
      FROM (SELECT c.post_id, count(*)::int AS n FROM social.comments c WHERE c.deleted_at IS NULL AND ${comments.mine} GROUP BY c.post_id) gone
     WHERE p.id = gone.post_id`;
  await tx.$executeRaw`UPDATE social.comments c SET deleted_at = now() WHERE c.deleted_at IS NULL AND ${comments.mine}`;
  await tx.$executeRaw`UPDATE social.posts c SET deleted_at = now() WHERE c.deleted_at IS NULL AND ${posts.mine}`;
  await tx.$executeRaw`UPDATE plugin_group_ops.group_posts c SET hidden_at = now() WHERE c.hidden_at IS NULL AND ${groupPosts.mine}`;
  await tx.$executeRaw`UPDATE plugin_group_ops.group_post_comments c SET hidden_at = now() WHERE c.hidden_at IS NULL AND ${groupComments.mine}`;
  await tx.socialAccount.updateMany({ where: { userId }, data: { postCount: 0 } });
  // These notices quote what was written.
  await tx.notification.deleteMany({ where: { actorId: userId, type: { in: ['POST_COMMENT', 'COMMENT_REPLY'] } } });

  await tx.$executeRaw`
    DELETE FROM social.post_reports o USING social.posts c WHERE c.id = o.post_id AND ${posts.mine} AND NOT ${posts.held}`;
  const removed: WrittenContent = {
    posts: await tx.$executeRaw`DELETE FROM social.posts c WHERE ${posts.mine} AND NOT ${posts.held}`,
    comments: await tx.$executeRaw`DELETE FROM social.comments c WHERE ${comments.mine} AND NOT ${comments.held}`,
    groupPosts: await tx.$executeRaw`DELETE FROM plugin_group_ops.group_posts c WHERE ${groupPosts.mine} AND NOT ${groupPosts.held}`,
    groupComments: await tx.$executeRaw`DELETE FROM plugin_group_ops.group_post_comments c WHERE ${groupComments.mine} AND NOT ${groupComments.held}`,
    polls: await tx.$executeRaw`DELETE FROM plugin_group_ops.group_polls c WHERE ${polls.mine} AND NOT ${polls.held}`,
  };
  return { removed, held: (await countWrittenContent(tx, userId)).held };
}

/** Deleted accounts that still have something stored under them. */
export async function deletedAuthors(db: Db): Promise<{ id: string; deletedAt: Date }[]> {
  return db.$queryRaw<{ id: string; deletedAt: Date }[]>`
    SELECT u.id, u.deleted_at AS "deletedAt" FROM core.users u
      LEFT JOIN social.social_accounts a ON a.user_id = u.id
     WHERE u.deleted_at IS NOT NULL AND (
           EXISTS (SELECT 1 FROM social.posts c WHERE c.author_id = a.id)
        OR EXISTS (SELECT 1 FROM social.comments c WHERE c.author_id = a.id)
        OR EXISTS (SELECT 1 FROM plugin_group_ops.group_posts c WHERE c.author_id = u.id)
        OR EXISTS (SELECT 1 FROM plugin_group_ops.group_post_comments c WHERE c.author_id = u.id)
        OR EXISTS (SELECT 1 FROM plugin_group_ops.group_polls c WHERE c.author_id = u.id))
     ORDER BY u.deleted_at, u.id`;
}
