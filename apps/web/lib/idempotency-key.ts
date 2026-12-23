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
 *  - an attempt to add or edit a record that got NO answer is remembered for OPEN_MS,
 *    also after a reload or a new sign-in, because it may have been saved: sending it
 *    again gets the first answer. Everything below is about attempts that were answered;
 *  - a second tab whose identical form was already being filled in when the first one was
 *    saved is the same attempt too, however much later it is sent;
 *  - otherwise it is forgotten after WINDOW_MS, so deliberately doing the same thing again
 *    a minute later — posting the same message, adding a second identical room —
 *    is a new attempt and really does create a second record;
 *  - it is also forgotten once a DIFFERENT write succeeds (`settleAttempt`).
 *    Like, unlike, like again is three decisions: replaying the first answer for
 *    the third would say "liked" and leave the post unliked.
 *
 * The storage entry is named after a HASH of the path and body, never the body
 * itself: request bodies carry passport numbers and other personal data, and
 * localStorage outlives the session. The name also holds the account, so another
 * account never repeats this one's attempt. Every entry is dropped when somebody signs
 * out (`clearIdempotencyKeys`, called from `clearAuth`); a session that ended by itself
 * keeps the unanswered ones, for the same person signing in again.
 */

import { typingSince } from './unsaved';

/** How long one submit attempt stays joinable across tabs. */
const WINDOW_MS = 30_000;
/** How long an attempt without an answer keeps its key. The server honours keys for 24 hours. */
const OPEN_MS = 60 * 60 * 1000;
const PREFIX = 'uc:idem:';
/** How long the first key for the same details comes out the same in every tab. */
const FIRST_KEY_MS = 10_000;
/** Attempts longer than this are not worth remembering; the key is per-call. */
const MAX_ATTEMPT_LENGTH = 200_000;

/** Recording a payment takes its key in the body: the server ties it to the payment itself. */
const INVOICE_PAYMENT = /^\/finance\/invoices\/[^/]+\/payments$/;
/** Paths that settle duplicates themselves — charges and sessions (the API agrees). */
const EXEMPT = [/^\/auth(\/|$)/, /^\/payments(?!\/[^/]+\/refund$)(\/|$)/, INVOICE_PAYMENT];

/**
 * Paths that add a record. Only these (and edits) keep the key of an unanswered attempt:
 * following, joining or cancelling can rightly be done again later, and must then not get
 * an old answer. A NEW endpoint that adds a record belongs in this list.
 */
const ADDS = [
  /^\/(bookings|groups|hotels|packages|pilgrims|visa-requests)$/,
  /^\/bookings\/[^/]+\/generate-invoice$/,
  /^\/hotels\/bookings$/,
  /^\/hotels\/[^/]+\/(allotments|assignments|room-types|rooms)$/,
  /^\/transport\/(assignments|drivers|routes|vehicles)$/,
  /^\/compliance\/visas(\/[^/]+\/documents)?$/,
  /^\/finance\/(invoices|budget-plans)$/,
  INVOICE_PAYMENT,
  /^\/marketplace\/(listings|quotes|requests|vendors)$/,
  /^\/marketplace\/listings\/[^/]+\/(bookings|inquiries)$/,
  /^\/marketplace\/requests\/[^/]+\/offers(\/[^/]+\/convert-to-booking)?$/,
  /^\/visa-requests\/[^/]+\/notes$/,
  /^\/groups\/[^/]+\/(documents|incidents|notes|polls|posts)$/,
  /^\/groups\/posts\/[^/]+\/comments$/,
  /^\/social\/(posts|posts\/[^/]+\/comments|conversations\/[^/]+\/messages)$/,
];

interface Held {
  id: string;
  at: number;
  /** Adds or edits a record: remembered for OPEN_MS while there is no answer. */
  open?: boolean;
  /** Edits a record: once answered it is over, because the record then has a new version. */
  edit?: boolean;
  /** When it was answered. A second tab sending the same form joins it for WINDOW_MS. */
  doneAt?: number;
  /** A later write ended it: the same details sent now are a new decision. */
  past?: boolean;
}

/** Whether the same details sent now are still that attempt. */
function joins(held: Partial<Held>, now: number): held is Held {
  if (!held.id || !held.at) return false;
  if (!held.doneAt) return now - held.at <= (held.open ? OPEN_MS : WINDOW_MS);
  if (!held.past && now - held.doneAt <= WINDOW_MS) return true;
  // This form was already being filled in when another tab saved the very same details.
  return !!held.open && typingSince() < held.doneAt && now - held.doneAt <= OPEN_MS;
}

/** Same-tab fallback when localStorage is unavailable (private mode, blocked site data). */
const memory = new Map<string, Held>();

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

/** The same UUID for the same text. */
function uuidFrom(text: string): string {
  const hex = [3, 4, 5].map((seed) => hash53(text, seed).toString(16).padStart(14, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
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
 * attempt. It only has to tell one browser's recent attempts apart, and it
 * must be synchronous because the key is computed inside the request call.
 */
function digest(text: string): string {
  return `${hash53(text, 1).toString(36)}.${hash53(text, 2).toString(36)}`;
}

function hash53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The remembered attempt behind a slot's stored value, or an empty one when it cannot be read. */
function readHeld(raw: string | null): Partial<Held> {
  try {
    return (JSON.parse(raw ?? '{}') as Partial<Held>) ?? {};
  } catch {
    return {};
  }
}

/**
 * Forgets every remembered attempt — called when somebody signs out, so nothing of it lingers
 * on the device. `keepUnanswered` is for a session that ended by itself: what was sent just
 * before may have been saved, and the same person signing in again must not save it twice.
 */
export function clearIdempotencyKeys({ keepUnanswered = false }: { keepUnanswered?: boolean } = {}) {
  const keep = (held: Partial<Held>) => keepUnanswered && !!held.open && !held.doneAt;
  for (const [slot, held] of memory) if (!keep(held)) memory.delete(slot);
  // A held refund names its owner, so it is as safe to keep.
  if (!keepUnanswered) heldMemory.clear();
  const ls = store();
  if (!ls) return;
  try {
    for (let i = ls.length - 1; i >= 0; i -= 1) {
      const name = ls.key(i);
      if ((!keepUnanswered && name?.startsWith(HELD_PREFIX)) || (name?.startsWith(PREFIX) && !keep(readHeld(ls.getItem(name))))) ls.removeItem(name);
    }
  } catch {
    /* site data blocked: nothing was stored either */
  }
}

/** A payment and a chat message are over once answered: saying the same again means it. */
const ENDS_AT_ONCE = /^\/finance\/invoices\/[^/]+\/payments$|^\/social\/conversations\/[^/]+\/messages$/;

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
  const path = pathOf(url);
  if (BACKGROUND.test(path)) return;
  const now = Date.now();
  eachHeld((held) => {
    if (key && held.id === key) {
      if (held.edit) return null;
      // The next payment or message is its own decision, even when it says the same.
      return ENDS_AT_ONCE.test(path) ? { id: held.id, at: held.at, doneAt: now, past: true } : { ...held, doneAt: now };
    }
    return held.doneAt && !held.past ? { ...held, past: true } : held;
  });
}

/** The server refused the attempt, so nothing was saved under its key: the next try starts afresh. */
export function dropAttempt(key: string) {
  eachHeld((held) => (held.id === key ? null : held));
}

/** Replaces or, with `null`, removes every remembered attempt. */
function eachHeld(next: (held: Held) => Held | null) {
  for (const [slot, held] of memory) {
    const now = next(held);
    if (now) memory.set(slot, now);
    else memory.delete(slot);
  }
  const ls = store();
  if (!ls) return;
  try {
    for (let i = ls.length - 1; i >= 0; i -= 1) {
      const name = ls.key(i);
      if (!name?.startsWith(PREFIX)) continue;
      const held = readHeld(ls.getItem(name));
      if (!held.id) continue; // unreadable: `prune` drops it with the next create
      const now = next(held as Held);
      if (!now) ls.removeItem(name);
      else if (now !== held) ls.setItem(name, JSON.stringify(now));
    }
  } catch {
    /* site data blocked: only this tab remembered them */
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
    const held = readHeld(ls.getItem(name));
    if (!held.at || now - held.at > OPEN_MS) ls.removeItem(name);
  }
}

/** Whose attempt it is, so another account on this browser never repeats it. */
function owner(): string {
  try {
    return String(JSON.parse(store()?.getItem('currentUser') ?? '{}')?.id ?? '');
  } catch {
    return '';
  }
}

/** A save made from an opened copy of a record; the server refuses it once that copy is old. */
const isEdit = (method: string, data: unknown) => method === 'PUT' && typeof (data as { rowVersion?: unknown } | null)?.rowVersion === 'number';

/**
 * True when sending this write again after a lost answer cannot save it twice: it adds or edits
 * a record, and its key is remembered until an answer comes.
 */
export function repeatIsSafe(method: string, url: string, data?: unknown): boolean {
  const verb = method.toUpperCase();
  return isEdit(verb, data) || (verb === 'POST' && ADDS.some((rule) => rule.test(pathOf(url))) && bodyText(data) !== null);
}

/** True for the one create whose key travels in the body instead of the header. */
export function takesKeyInBody(url: string): boolean {
  return INVOICE_PAYMENT.test(pathOf(url));
}

/**
 * The key for this write, or `undefined` when the request should carry none
 * (neither a create nor an edit, a body that cannot be compared, or a path with its own rules).
 */
export function idempotencyKeyFor(method: string, url: string, data?: unknown): string | undefined {
  const verb = method.toUpperCase();
  const edit = isEdit(verb, data);
  if (verb !== 'POST' && !edit) return undefined;
  const path = pathOf(url);
  if (EXEMPT.some((rule) => rule.test(path))) return undefined;
  return keyOfAttempt(verb, path, data, repeatIsSafe(verb, path, data), edit);
}

/**
 * The key a payment is recorded under. What the page showed as paid is left out: after a lost
 * answer it can include this very payment, which must still count as the same attempt.
 */
export function paymentKeyFor(url: string, payment: object): string {
  const { expectedPaidCents: _shown, ...entered } = payment as Record<string, unknown>;
  return keyOfAttempt('POST', pathOf(url), entered, true, false) ?? uuid();
}

function keyOfAttempt(verb: string, path: string, data: unknown, open: boolean, edit: boolean): string | undefined {
  const body = bodyText(data);
  if (body === null) return undefined;
  const now = Date.now();
  if (body.length > MAX_ATTEMPT_LENGTH) return uuid();
  const attempt = `${owner()} ${verb} ${path} ${body}`;
  const slot = `${PREFIX}${digest(attempt)}`;
  const next = (last?: Held): Held => ({
    // Two tabs pressing Save at the same moment cannot see each other's entry yet, so the first
    // key for these details is worked out from them and comes out the same in both.
    id: open && !last?.id ? uuidFrom(`${attempt} ${Math.floor(now / FIRST_KEY_MS)}`) : uuid(),
    at: now, ...(open ? { open } : {}), ...(edit ? { edit } : {}),
  });
  const inThisTab = () => {
    const held = memory.get(slot);
    if (held && joins(held, now)) return held.id;
    const made = next(held);
    memory.set(slot, made);
    return made.id;
  };

  const ls = store();
  if (!ls) return inThisTab();
  try {
    prune(ls, now);
    const held = readHeld(ls.getItem(slot));
    if (joins(held, now)) return held.id;
    const made = next(held as Held);
    ls.setItem(slot, JSON.stringify(made));
    return made.id;
  } catch {
    // Site data is blocked: remembered for this tab only.
    return inThisTab();
  }
}
