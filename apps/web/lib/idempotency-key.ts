/**
 * The `Idempotency-Key` the shared API client sends on creates (N-FORM-1).
 *
 * `lib/single-flight.ts` joins identical writes that overlap in ONE tab, and that
 * is where its protection stops: a second tab, a retry after a token refresh or a
 * flaky connection each send their own request, and A12 got five pilgrims from
 * five identical submissions — two of them from two real browser tabs signed in
 * as the same operator.
 *
 * So every create now carries a key the SERVER settles
 * (platform/api/src/common/idempotency/idempotency.interceptor.ts): the first
 * request creates the record, and any duplicate carrying the same key gets that
 * first response back instead of creating a second one.
 *
 * The key identifies one SUBMIT ATTEMPT, not one tab and not one keystroke:
 *
 *  - it is derived from the method, the URL and the exact body, so a changed form
 *    is a different attempt (and the server refuses a reused key with a changed
 *    body outright);
 *  - it is remembered in `localStorage`, which every tab of the origin shares, so
 *    two tabs submitting the same form are the same attempt;
 *  - it is forgotten after WINDOW_MS, so deliberately doing the same thing again
 *    a minute later — posting the same message, adding a second identical room —
 *    is a new attempt and really does create a second record;
 *  - it is also forgotten once a DIFFERENT write succeeds (`settleAttempt`).
 *    Like, unlike, like again is three decisions: replaying the first answer for
 *    the third would say "liked" and leave the post unliked.
 *
 * The storage entry is named after a HASH of the path and body, never the body
 * itself: request bodies carry passport numbers and other personal data, and
 * localStorage outlives the session. Every entry is also dropped when a session
 * ends (`clearIdempotencyKeys`, called from `clearAuth`).
 */

/** How long one submit attempt stays joinable across tabs. */
const WINDOW_MS = 30_000;
const PREFIX = 'uc:idem:';
/** Attempts longer than this are not worth remembering; the key is per-call. */
const MAX_SLOT_LENGTH = 4_000;

/** Paths that settle duplicates themselves — charges and sessions (the API agrees). */
const EXEMPT = [/^\/auth(\/|$)/, /^\/payments(?!\/[^/]+\/refund$)(\/|$)/, /^\/finance\/invoices\/[^/]+\/payments$/];

/** Same-tab fallback when localStorage is unavailable (private mode, blocked site data). */
const memory = new Map<string, { id: string; at: number; done?: boolean }>();

function uuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  // Fallback for contexts without randomUUID: still 122 bits of randomness.
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The server answered with the stored result of an earlier identical attempt
 * (`Idempotent-Replay: true`, idempotency.interceptor.ts): nothing new happened.
 */
export function isIdempotentReplay(response: { headers?: unknown }): boolean {
  const headers = response.headers as Record<string, unknown> | undefined;
  return String(headers?.['idempotent-replay'] ?? '') === 'true';
}

/** The request body as a comparable string, or `null` when it cannot be compared. */
function bodyText(data: unknown): string | null {
  if (data === undefined || data === null) return '';
  if (typeof data === 'string') return data;
  if (typeof FormData !== 'undefined' && data instanceof FormData) return null;
  if (typeof Blob !== 'undefined' && data instanceof Blob) return null;
  if (typeof data !== 'object') return String(data);
  try {
    return JSON.stringify(data);
  } catch {
    return null;
  }
}

function pathOf(url: string): string {
  const path = (url || '/').split('?')[0];
  return (path.startsWith('http') ? new URL(path).pathname : path).replace(/^\/proxy-api/, '').replace(/^\/api\/v\d+/, '') || '/';
}

function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * A 106-bit, non-cryptographic digest (two seeded 53-bit cyrb53 passes) of an
 * attempt. It only has to tell attempts apart inside a 30-second window, and it
 * must be synchronous because the key is computed inside the request call.
 */
function digest(text: string): string {
  const pass = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  return `${pass(1)}.${pass(2)}`;
}

/** Forgets every remembered attempt — called when a session ends, so nothing of it lingers on the device. */
export function clearIdempotencyKeys() {
  memory.clear();
  heldMemory.clear();
  const ls = store();
  if (!ls) return;
  try {
    for (let i = ls.length - 1; i >= 0; i -= 1) {
      const name = ls.key(i);
      if (name?.startsWith(PREFIX) || name?.startsWith(HELD_PREFIX)) ls.removeItem(name);
    }
  } catch {
    /* site data blocked: nothing was stored either */
  }
}

/** Writes the app sends on its own while someone reads; they decide nothing. */
const BACKGROUND = /\/read$/;

/**
 * The write carrying `key` (or none) was answered with success, so the attempts answered
 * before it are over: sending one of them again now is a new decision about changed data.
 *
 * Kept joinable: this write itself, so a second tab submitting the same form still creates
 * one record, and any attempt that never got an answer, so its retry cannot create a second.
 */
export function settleAttempt(url: string, key?: string) {
  if (BACKGROUND.test(pathOf(url))) return;
  for (const [slot, held] of memory) {
    if (key && held.id === key) memory.set(slot, { ...held, done: true });
    else if (held.done) memory.delete(slot);
  }
  const ls = store();
  if (!ls) return;
  try {
    for (let i = ls.length - 1; i >= 0; i -= 1) {
      const name = ls.key(i);
      if (!name?.startsWith(PREFIX)) continue;
      let held: { id?: string; at?: number; done?: boolean };
      try {
        held = JSON.parse(ls.getItem(name) ?? '{}');
      } catch {
        continue; // unreadable: `prune` drops it with the next create
      }
      if (key && held.id === key) ls.setItem(name, JSON.stringify({ ...held, done: true }));
      else if (held.done) ls.removeItem(name);
    }
  } catch {
    /* site data blocked: nothing was stored either */
  }
}

/**
 * A refund sent without a definite answer yet. It outlives the dialog and a reload, and
 * lasts almost as long as the server keeps the key (24 hours), so coming back to the
 * payment later still repeats the same attempt instead of starting a second refund.
 */
export interface HeldRefund {
  key: string;
  amountInput: string;
  amount: number;
  reason: string;
  /** The refunded total when the attempt began: the server refuses it once that has moved. */
  expectedRefundedCents: number;
  /** Who made it. Another account on this browser starts from the payment as it stands. */
  owner?: string;
  /** When the key was first claimed: retries must not stretch the hold past the server's 24 hours. */
  at?: number;
}

const HELD_PREFIX = 'uc:refund-attempt:';
const HELD_MS = 23 * 60 * 60 * 1000;
const heldMemory = new Map<string, string>();

export function holdRefund(paymentId: string, attempt: HeldRefund) {
  const value = JSON.stringify({ ...attempt, at: attempt.at ?? Date.now() });
  heldMemory.set(paymentId, value);
  try {
    store()?.setItem(`${HELD_PREFIX}${paymentId}`, value);
  } catch {
    /* site data blocked: held for this tab only */
  }
}

export function heldRefund(paymentId: string, owner?: string): HeldRefund | null {
  let raw: string | null = null;
  try {
    const ls = store();
    raw = ls ? ls.getItem(`${HELD_PREFIX}${paymentId}`) : (heldMemory.get(paymentId) ?? null);
    const held = raw ? JSON.parse(raw) : null;
    if (held?.key && Date.now() - Number(held.at) < HELD_MS) return held.owner === owner ? held : null;
  } catch {
    /* unreadable: nothing held */
  }
  releaseRefund(paymentId);
  return null;
}

export function releaseRefund(paymentId: string) {
  heldMemory.delete(paymentId);
  try {
    store()?.removeItem(`${HELD_PREFIX}${paymentId}`);
  } catch {
    /* site data blocked */
  }
}

/** Drops entries of attempts that are over, so the shared slot list stays short. */
function prune(ls: Storage, now: number) {
  for (let i = ls.length - 1; i >= 0; i -= 1) {
    const name = ls.key(i);
    if (!name?.startsWith(PREFIX)) continue;
    try {
      const at = Number(JSON.parse(ls.getItem(name) ?? '{}').at);
      if (!at || now - at > WINDOW_MS) ls.removeItem(name);
    } catch {
      ls.removeItem(name);
    }
  }
}

/**
 * The key for this write, or `undefined` when the request should carry none
 * (not a create, a body that cannot be compared, or a path with its own rules).
 */
export function idempotencyKeyFor(method: string, url: string, data?: unknown): string | undefined {
  if (method.toUpperCase() !== 'POST') return undefined;
  const path = pathOf(url);
  if (EXEMPT.some((rule) => rule.test(path))) return undefined;
  const body = bodyText(data);
  if (body === null) return undefined;

  const now = Date.now();
  const attempt = `${path} ${body}`;
  if (PREFIX.length + attempt.length > MAX_SLOT_LENGTH) return uuid();
  const slot = `${PREFIX}${digest(attempt)}`;

  const ls = store();
  if (!ls) {
    const held = memory.get(slot);
    if (held && now - held.at <= WINDOW_MS) return held.id;
    const id = uuid();
    memory.set(slot, { id, at: now });
    return id;
  }
  try {
    prune(ls, now);
    const raw = ls.getItem(slot);
    if (raw) {
      const held = JSON.parse(raw) as { id?: string; at?: number };
      if (held.id && held.at && now - held.at <= WINDOW_MS) return held.id;
    }
    const id = uuid();
    ls.setItem(slot, JSON.stringify({ id, at: now }));
    return id;
  } catch {
    return uuid();
  }
}
