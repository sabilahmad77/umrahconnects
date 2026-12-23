import { apiClient } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error';

/**
 * Report and block (C15, Google Play user-generated content policy). Contract from the
 * safety lane:
 *
 *   POST   /social/reports { targetType, targetId, reason, note? } → 2xx. Reporting the
 *          same thing again is idempotent: the open report comes back, also 2xx.
 *   POST   /social/blocks { userId }      → { userId, displayName, avatarUrl, blockedAt }
 *   DELETE /social/blocks/:userId         → { userId, blocked: false }
 *   GET    /social/blocks                 → [{ userId, displayName, avatarUrl, blockedAt }], or the same inside { items, total }
 *   A direct message to someone who blocked the sender is refused with 403 BLOCKED.
 */
export const REPORTS_PATH = '/social/reports';
export const BLOCKS_PATH = '/social/blocks';
export const MAX_REPORT_NOTE = 1000;

export type ReportTargetType = 'post' | 'comment' | 'message' | 'user' | 'group_post' | 'group_comment';
export type ReportReason = 'spam' | 'abuse' | 'inappropriate' | 'impersonation' | 'other';

export const REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: 'spam', label: 'Spam or a scam' },
  { value: 'abuse', label: 'Harassment, hate or threats' },
  { value: 'inappropriate', label: 'Inappropriate or offensive content' },
  { value: 'impersonation', label: 'Pretending to be someone else' },
  { value: 'other', label: 'Something else' },
];

export const TARGET_NOUN: Record<ReportTargetType, string> = { post: 'post', comment: 'comment', message: 'message', user: 'profile', group_post: 'post', group_comment: 'comment' };

export interface BlockedAccount {
  userId: string;
  /** Null when the person no longer has a community profile. */
  displayName: string | null;
  avatarUrl?: string | null;
  blockedAt: string;
}

export interface ReportInput {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  note?: string;
}

/** The request body, or the reason it must not be sent. A note is optional and trimmed. */
export function reportBody(input: ReportInput): { body: ReportInput } | { problem: string } {
  if (!input.targetId) return { problem: 'There is nothing to report.' };
  if (!REPORT_REASONS.some((r) => r.value === input.reason)) return { problem: 'Choose a reason.' };
  const note = input.note?.trim() ?? '';
  if (note.length > MAX_REPORT_NOTE) return { problem: `Keep the note under ${MAX_REPORT_NOTE} characters.` };
  return { body: { targetType: input.targetType, targetId: input.targetId, reason: input.reason, ...(note ? { note } : {}) } };
}

export async function sendReport(input: ReportInput): Promise<void> {
  const built = reportBody(input);
  if ('problem' in built) throw new Error(built.problem);
  await apiClient.post(REPORTS_PATH, built.body);
}

/** Reads the list both as a plain array and as `{ items, total }`: the API has returned each, and a mismatch would look like an empty list. */
export async function listBlocks(): Promise<BlockedAccount[]> {
  const data = (await apiClient.get(BLOCKS_PATH)).data?.data;
  return (Array.isArray(data) ? data : data?.items) ?? [];
}
export const blockUser = async (userId: string) => (await apiClient.post(BLOCKS_PATH, { userId })).data?.data as BlockedAccount;
export const unblockUser = async (userId: string) => (await apiClient.delete(`${BLOCKS_PATH}/${encodeURIComponent(userId)}`)).data?.data as { userId: string; blocked: false };

export const BLOCKED_MESSAGE = 'You can’t message this person.';

/** True for the 403 BLOCKED a direct message gets when the recipient blocked the sender. */
export function isBlockedRefusal(error: unknown): boolean {
  const response = (error as any)?.response;
  return response?.status === 403 && response?.data?.error?.code === 'BLOCKED';
}

/** What a failed direct message says: the block, or the server's own message. */
export function sendFailureMessage(error: unknown): string {
  return isBlockedRefusal(error) ? BLOCKED_MESSAGE : apiErrorMessage(error, 'Your message could not be sent. Try again.');
}
