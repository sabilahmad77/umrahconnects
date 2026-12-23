/**
 * Account preferences (`GET/PUT /users/me/preferences`) and the password rule, as on the website.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
export const CATEGORIES = [
  { key: 'community', label: 'Community activity', text: 'Comments, replies and reactions on your posts.' },
  { key: 'connections', label: 'Connections', text: 'Connection requests and accepted requests.' },
  { key: 'messages', label: 'Messages', text: 'New direct messages.' },
  { key: 'groups', label: 'Groups', text: 'Invitations, new dates and cancellations of trip groups.' },
  { key: 'requests', label: 'Requests and offers', text: 'Marketplace inquiries, offers, quotes and their decisions.' },
  { key: 'bookings', label: 'Bookings and payments', text: 'New bookings, changes to your bookings, payments and refunds, and drivers’ licences that expire soon.' },
  { key: 'visa', label: 'Visa updates', text: 'Visa requests and status changes, and passports and visas that expire soon.' },
] as const;
export type NotificationCategory = (typeof CATEGORIES)[number]['key'];

/** Emails only: the app itself is in English. */
export const EMAIL_LANGUAGES: Record<string, string> = { en: 'English', ar: 'العربية (Arabic)' };

/** The server's rule: 8 to 128 characters with a letter and a number. */
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;

/** What is wrong with a password change, or null when it can be sent. */
export function passwordProblem(current: string, next: string, again: string): string | null {
  if (!current) return 'Enter your current password.';
  if (!PASSWORD_RULE.test(next)) return 'Use at least 8 characters with a letter and a number.';
  if (next === current) return 'Choose a new password that is different from your current one.';
  if (next !== again) return 'The new passwords do not match.';
  return null;
}
