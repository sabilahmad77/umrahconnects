/**
 * How long personal data is kept, as server settings. Every period is off until the owner sets
 * it: an empty value or 0 means "keep", exactly as before these settings existed.
 *
 * Bookings, invoices and payments have no setting on purpose. No rule here ever deletes them.
 */
export const RETENTION_PERIODS = {
  /** Direct messages an account sent, counted from the day that account was deleted. */
  deletedAccountMessages: 'RETENTION_DELETED_ACCOUNT_MESSAGES_DAYS',
  /** Traveler records, counted from the day they were archived. */
  archivedTravelers: 'RETENTION_ARCHIVED_TRAVELERS_DAYS',
  /** Files of finished visa cases, counted from the end of the trip, the refusal or the cancellation. */
  visaFiles: 'RETENTION_VISA_FILES_DAYS',
  /** Verification documents of approved organizations, counted from the day the organization was archived. */
  approvedKyc: 'RETENTION_APPROVED_KYC_DAYS',
  /** Verification documents that were rejected or replaced, counted from that decision. */
  rejectedKyc: 'RETENTION_REJECTED_KYC_DAYS',
  /** Email, IP address and device in the audit log. The rows themselves stay. */
  auditDetails: 'RETENTION_AUDIT_DETAILS_DAYS',
  /** Moderation reports, counted from the decision. */
  closedReports: 'RETENTION_CLOSED_REPORTS_DAYS',
  /** Contact form messages, counted from the day they were resolved or archived. */
  closedInquiries: 'RETENTION_CLOSED_INQUIRIES_DAYS',
  /** Traveler data of an organization, counted from the day its last member left. */
  closedOrganizationTravelers: 'RETENTION_CLOSED_ORGANIZATION_TRAVELERS_DAYS',
} as const;

export type RetentionPeriod = keyof typeof RETENTION_PERIODS;

/** "true": posts and comments go with the account that wrote them. Otherwise they stay, unnamed. */
export const REMOVE_POSTS_SETTING = 'ACCOUNT_DELETION_REMOVES_POSTS';

/** A mistyped "3" or "36500" is refused instead of deleting almost everything or nothing. */
export const MIN_DAYS = 30;
export const MAX_DAYS = 3650;

export interface RetentionSettings {
  /** Days per rule; null = off. */
  days: Record<RetentionPeriod, number | null>;
  removePosts: boolean;
}

type Env = (name: string) => string | undefined;

export function readRetentionSettings(env: Env): { settings: RetentionSettings; problems: string[] } {
  const problems: string[] = [];
  const days = {} as RetentionSettings['days'];
  for (const [rule, name] of Object.entries(RETENTION_PERIODS) as [RetentionPeriod, string][]) {
    const raw = env(name)?.trim() ?? '';
    days[rule] = null;
    if (raw === '' || raw === '0') continue;
    const value = Number(raw);
    if (/^\d+$/.test(raw) && value >= MIN_DAYS && value <= MAX_DAYS) days[rule] = value;
    else problems.push(`${name} must be empty, 0 (off) or a whole number of days from ${MIN_DAYS} to ${MAX_DAYS}`);
  }
  const posts = env(REMOVE_POSTS_SETTING)?.trim() ?? '';
  if (!['', 'true', 'false'].includes(posts)) problems.push(`${REMOVE_POSTS_SETTING} must be true or false`);
  return { settings: { days, removePosts: posts === 'true' }, problems };
}
