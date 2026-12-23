/**
 * Sending something again after its answer was lost must not save it twice.
 *
 * The server settles every POST that carries a key once: a repeat with the same key gets the
 * first answer. So the app has to use the same key again, also when the form was closed and
 * filled in a second time. This remembers the key of every new record whose fate is unknown.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */

import { momentFields } from './dates.ts';

export interface Attempt { path: string; what: string; key: string }

/** What is kept on the device, so that closing the app does not lose it: whose, and fingerprint, key and time of each. */
export interface SavedAttempts { owner: string | null; open: [string, string, number][] }

/** How long an unanswered attempt is remembered. The server keeps keys for 24 hours. */
export const REMEMBER_MS = 60 * 60 * 1000;

/**
 * Paths that add a record. Only these are remembered: joining, following or cancelling can
 * rightly be done again later, and must then not get an old answer.
 */
const ADDS = [
  /^\/(bookings|groups|pilgrims|visa-requests)$/,
  /^\/hotels\/bookings$/,
  /^\/transport\/assignments$/,
  /^\/compliance\/visas(\/[^/]+\/documents)?$/,
  /^\/finance\/(invoices|budget-plans)$/,
  /^\/finance\/invoices\/[^/]+\/payments$/,
  /^\/marketplace\/(listings|quotes|requests|vendors)$/,
  /^\/marketplace\/(listings\/[^/]+\/(bookings|inquiries)|requests\/[^/]+\/offers)$/,
  /^\/visa-requests\/[^/]+\/notes$/,
  /^\/groups\/[^/]+\/(documents|incidents|notes|polls|posts)$/,
  /^\/groups\/posts\/[^/]+\/comments$/,
  /^\/social\/(posts|posts\/[^/]+\/comments|conversations\/[^/]+\/messages)$/,
];
export const addsRecord = (path: string) => ADDS.some((rule) => rule.test(path));

/** The one path that takes its key in the body: the server ties it to the payment itself. */
export const keyGoesInBody = (path: string) => /^\/finance\/invoices\/[^/]+\/payments$/.test(path);

/** What makes two saves the same. A payment received today carries the time it was sent, so its day counts, not its time. */
const essence = (path: string, body: unknown): unknown =>
  keyGoesInBody(path) && body && typeof body === 'object' && 'paidAt' in body
    ? { ...body, paidAt: momentFields(String(body.paidAt)).day }
    : body ?? null;

/** Short things people see appear at once; they need no word about a repeat. */
export const repeatNeedsNotice = (path: string) => !/^\/(social|groups\/)/.test(path) && !keyGoesInBody(path);

/** True when an answer tells what happened to the attempt; false when it may still have been saved. */
export function settles(status: number | undefined, code?: string): boolean {
  if (status === undefined || status >= 500) return false;
  // Refused before the server looked at the key, so an earlier try with it is still open.
  if (status === 401 || status === 403 || status === 408 || status === 429) return false;
  return code !== 'IDEMPOTENT_REQUEST_IN_PROGRESS';
}

/** Tells two sets of details apart without keeping them: they can hold names and amounts. */
export function fingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${text.length.toString(36)}-${(b >>> 0).toString(36)}-${(a >>> 0).toString(36)}`;
}

export function newKey(): string {
  const part = () => Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${part()}${part()}`;
}

export function createAttempts(now: () => number = Date.now, makeKey: () => string = newKey, changed: (state: SavedAttempts) => void = () => undefined) {
  const open = new Map<string, { key: string; at: number }>();
  let owner: string | null = null;
  const save = () => changed({ owner, open: [...open].map(([what, { key, at }]) => [what, key, at]) });
  return {
    /** Takes back what an earlier run of the app left open. */
    restore(state: SavedAttempts | null) {
      if (!state || owner || open.size || !Array.isArray(state.open)) return;
      owner = state.owner;
      for (const [what, key, at] of state.open) open.set(what, { key, at });
    },
    /** Another account must never repeat this one's attempts; the same person signing in again may. */
    belongTo(user: string) {
      if (user === owner) return;
      open.clear();
      owner = user;
      save();
    },
    /** The key to send with: the one of the same unanswered attempt, else `own`, else a new one. */
    start(path: string, body: unknown, own?: string): Attempt {
      for (const [what, entry] of open) if (now() - entry.at > REMEMBER_MS) open.delete(what);
      const what = fingerprint(`${path} ${JSON.stringify(essence(path, body))}`);
      const key = open.get(what)?.key ?? own ?? makeKey();
      open.set(what, { key, at: now() });
      save();
      return { path, what, key };
    },
    answered(attempt: Attempt, status: number | undefined, code?: string) {
      if (!settles(status, code)) return;
      // A form that keeps one key may have used it for changed details too; the key is spent for all of them.
      for (const [what, entry] of open) if (entry.key === attempt.key) open.delete(what);
      save();
    },
  };
}

/** Waits for `work`, but no longer than `ms`. Never rejects. */
export function atMost(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => { clearTimeout(timer); resolve(); };
    work.then(done, done);
  });
}
