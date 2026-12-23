/**
 * Report and block (`POST /social/reports`, `POST/DELETE/GET /social/blocks`).
 * Store policy for user-generated content: anyone can flag a post, comment, message or
 * profile, and block the person behind it.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
export type ReportTarget = 'post' | 'comment' | 'message' | 'user' | 'group_post' | 'group_comment';

/** The server's reason enum, exactly: `spam | abuse | inappropriate | impersonation | other`. */
export const REPORT_REASONS = [
  { key: 'spam', label: 'Spam or scam' },
  { key: 'abuse', label: 'Harassment, hate or threats' },
  { key: 'inappropriate', label: 'Sexual or inappropriate content' },
  { key: 'impersonation', label: 'Pretending to be someone else' },
  { key: 'other', label: 'Something else' },
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number]['key'];

const REASON_KEYS = new Set<string>(REPORT_REASONS.map((r) => r.key));
/** The server accepts a note of up to 1000 characters. */
export const REPORT_NOTE_MAX = 1000;

export interface ReportBody {
  targetType: ReportTarget;
  targetId: string;
  reason: ReportReason;
  note?: string;
}

/** The report body, or null when something required is missing. A blank note is left out. */
export function reportBody(targetType: ReportTarget, targetId: unknown, reason: string, note?: string | null): ReportBody | null {
  if (typeof targetId !== 'string' || !targetId) return null;
  if (!REASON_KEYS.has(reason)) return null;
  const n = (note ?? '').trim().slice(0, REPORT_NOTE_MAX);
  return { targetType, targetId, reason: reason as ReportReason, ...(n ? { note: n } : {}) };
}

const TARGET_NAME: Record<ReportTarget, string> = { post: 'post', comment: 'comment', message: 'message', user: 'profile', group_post: 'post', group_comment: 'comment' };
export function reportTitle(target: ReportTarget): string {
  return `Report this ${TARGET_NAME[target]}`;
}

/**
 * The user id behind a post, comment, message or profile, when the API supplies one.
 * Group posts and comments carry the author's user id (`authorId`) beside `authorName`.
 * Other posts, comments and messages carry a social-account id (`author.id`, `senderId`), which is
 * not a user id, so it is never sent as one: without a user id, Block is not offered.
 */
export function blockTargetUserId(item: unknown): string | null {
  const it = item as {
    userId?: unknown; authorUserId?: unknown; senderUserId?: unknown; authorId?: unknown; authorName?: unknown;
    author?: { userId?: unknown }; sender?: { userId?: unknown }; account?: { userId?: unknown };
  } | null;
  const candidates = [it?.author?.userId, it?.sender?.userId, it?.account?.userId, it?.authorUserId, it?.senderUserId, it?.userId, it?.authorName !== undefined ? it.authorId : undefined];
  const found = candidates.find((v) => typeof v === 'string' && v.length > 0);
  return (found as string | undefined) ?? null;
}

/** What the "…" menu offers for one item. Your own content can't be reported or blocked. */
export function moderationActions(item: unknown, viewerUserId: string | null | undefined): { report: boolean; block: string | null } {
  const mine = (item as { isMine?: unknown } | null)?.isMine === true;
  if (mine) return { report: false, block: null };
  const target = blockTargetUserId(item);
  return { report: true, block: target && target !== viewerUserId ? target : null };
}

/** A conversation's title: its own name, or the other person's (a direct message has no name). */
export function conversationName(conv: unknown): string {
  const c = conv as { name?: unknown; other?: { displayName?: unknown } | null } | null | undefined;
  const found = [c?.name, c?.other?.displayName].find((v) => typeof v === 'string' && v.trim());
  return (found as string | undefined) ?? 'Conversation';
}

/** `403 BLOCKED` on sending a direct message: one of you has blocked the other. */
export function isBlockedError(status: number | undefined, code: string | null | undefined): boolean {
  return status === 403 && code === 'BLOCKED';
}
export const BLOCKED_MESSAGE = "You can't send messages in this conversation.";

/**
 * Rows of `GET /social/blocks`: a list of `{ userId, displayName, avatarUrl, blockedAt }`.
 * Also tolerant of `{ items }` and of a nested `user`.
 */
export function blockedUsers(data: unknown): { userId: string; name: string }[] {
  const rows = Array.isArray(data) ? data : Array.isArray((data as { items?: unknown })?.items) ? (data as { items: unknown[] }).items : [];
  return rows.flatMap((row) => {
    const r = row as { userId?: unknown; blockedUserId?: unknown; displayName?: unknown; name?: unknown; user?: { id?: unknown; displayName?: unknown; firstName?: unknown; lastName?: unknown } };
    const userId = [r.blockedUserId, r.userId, r.user?.id].find((v) => typeof v === 'string' && v) as string | undefined;
    if (!userId) return [];
    const full = [r.user?.firstName, r.user?.lastName].filter((v) => typeof v === 'string' && v).join(' ');
    const name = [r.displayName, r.name, r.user?.displayName, full].find((v) => typeof v === 'string' && v) as string | undefined;
    return [{ userId, name: name ?? 'Member' }];
  });
}
