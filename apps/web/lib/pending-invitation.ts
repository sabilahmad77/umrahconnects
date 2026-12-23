/**
 * An invitation that waits for its reader to confirm their email address.
 *
 * The invitation pages take the token out of the address bar and keep it in
 * memory. A new account has to confirm its email first, which happens in
 * another tab, so only in that case the token is kept in this browser: for one
 * account, for a day at most, until it is answered or the session ends.
 */
const KEY = 'uc.pendingInvitation';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type InvitationPath = '/join-organization' | '/travel-plan/link';
const PATHS: InvitationPath[] = ['/join-organization', '/travel-plan/link'];

export interface PendingInvitation {
  path: InvitationPath;
  token: string;
}

export function rememberInvitation(userId: string, invitation: PendingInvitation): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...invitation, userId, savedAt: Date.now() }));
  } catch {
    // Storage is off: the link in the invitation email still works.
  }
}

/** The invitation this account was reading, if it is still fresh. */
export function pendingInvitation(userId: string | undefined): PendingInvitation | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!saved || !userId || saved.userId !== userId) return null;
    const age = Date.now() - saved.savedAt;
    if (!(age >= 0 && age < MAX_AGE_MS) || !PATHS.includes(saved.path) || typeof saved.token !== 'string' || !saved.token) {
      forgetInvitation();
      return null;
    }
    return { path: saved.path, token: saved.token };
  } catch {
    return null;
  }
}

export function forgetInvitation(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
