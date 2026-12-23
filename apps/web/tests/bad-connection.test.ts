import type { AxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A save whose answer never came may have been saved. These tests hold the rules that keep it
 * from being saved twice and keep what was typed: which key a repeat carries, when an attempt is
 * over, what the person is told, and what happens when the session ends with a form open.
 */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as unknown as Storage;
}

/** A field on the page, as far as lib/unsaved.ts looks at one. */
function field(value = '', over: Record<string, unknown> = {}) {
  return { type: 'text', value, isConnected: true, matches: (selector: string) => selector === 'input, textarea, select', closest: () => ({}), ...over };
}

const MINUTE = 60_000;
const booking = { packageId: 'p1', leadPilgrimId: 't1', paxAdult: 2 };

let keys: typeof import('../lib/idempotency-key');
let unsaved: typeof import('../lib/unsaved');

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2027-01-10T08:00:00Z') });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.resetModules();
  keys = await import('../lib/idempotency-key');
  unsaved = await import('../lib/unsaved');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('trying again after no answer', () => {
  it('keeps the key of a new record for an hour, not half a minute', () => {
    const lost = keys.idempotencyKeyFor('post', '/bookings', booking);
    vi.advanceTimersByTime(59 * MINUTE);
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).toBe(lost);
    vi.advanceTimersByTime(2 * MINUTE);
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).not.toBe(lost);
  });

  it('does not do so for things that can rightly be done again, such as following', () => {
    const lost = keys.idempotencyKeyFor('post', '/social/accounts/a1/follow', { following: true });
    vi.advanceTimersByTime(MINUTE);
    expect(keys.idempotencyKeyFor('post', '/social/accounts/a1/follow', { following: true })).not.toBe(lost);
  });

  it('remembers long forms too', () => {
    const long = { title: 'Family room', description: 'x'.repeat(20_000) };
    expect(keys.idempotencyKeyFor('post', '/marketplace/listings', long)).toBe(keys.idempotencyKeyFor('post', '/marketplace/listings', long));
  });

  it('starts afresh once the server refused it', () => {
    const refused = keys.idempotencyKeyFor('post', '/bookings', booking)!;
    vi.advanceTimersByTime(6 * MINUTE);
    keys.dropAttempt(refused);
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).not.toBe(refused);
  });

  it('survives a session that ended by itself, not a sign-out', () => {
    const lost = keys.idempotencyKeyFor('post', '/bookings', booking)!;
    vi.advanceTimersByTime(6 * MINUTE);
    keys.clearIdempotencyKeys({ keepUnanswered: true });
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).toBe(lost);
    keys.clearIdempotencyKeys();
    expect(localStorage.length).toBe(0);
  });

  it('is never repeated by another account on the same browser', () => {
    localStorage.setItem('currentUser', JSON.stringify({ id: 'u1' }));
    const mine = keys.idempotencyKeyFor('post', '/bookings', booking);
    localStorage.setItem('currentUser', JSON.stringify({ id: 'u2' }));
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).not.toBe(mine);
  });

  it('covers edits of an opened record until they are answered', () => {
    const edit = { rowVersion: 4, notes: 'Late arrival' };
    const lost = keys.idempotencyKeyFor('put', '/bookings/b1', edit)!;
    vi.advanceTimersByTime(6 * MINUTE);
    expect(keys.idempotencyKeyFor('put', '/bookings/b1', edit)).toBe(lost);
    keys.settleAttempt('/bookings/b1', lost);
    expect(keys.idempotencyKeyFor('put', '/bookings/b1', edit)).not.toBe(lost);
    expect(keys.idempotencyKeyFor('put', '/finance/invoices/i1', { notes: 'x' })).toBeUndefined();
  });
});

describe('recording a payment', () => {
  const path = '/finance/invoices/i1/payments';
  const paid = { amountCents: 10_000, method: 'cash', expectedPaidCents: 0 };

  it('is the same attempt although the page now shows it as paid', () => {
    const lost = keys.paymentKeyFor(path, paid);
    vi.advanceTimersByTime(6 * MINUTE);
    expect(keys.paymentKeyFor(path, { ...paid, expectedPaidCents: 10_000 })).toBe(lost);
    expect(keys.paymentKeyFor(path, { ...paid, amountCents: 20_000 })).not.toBe(lost);
  });

  it('is a second payment once the first one was answered, however soon', () => {
    const first = keys.paymentKeyFor(path, paid);
    keys.settleAttempt(path, first);
    expect(keys.paymentKeyFor(path, { ...paid, expectedPaidCents: 10_000 })).not.toBe(first);
  });
});

describe('the same form in two tabs', () => {
  it('sends one key when both are saved at the same moment, before either sees the other', () => {
    const inFirst = keys.idempotencyKeyFor('post', '/bookings', booking);
    vi.stubGlobal('localStorage', memoryStorage());
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).toBe(inFirst);
    expect(inFirst).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('counts as one save when the second was already filled in as the first was saved', () => {
    const here = field();
    unsaved.rememberField(here);
    here.value = 'Bilal';
    vi.advanceTimersByTime(MINUTE);
    const there = keys.idempotencyKeyFor('post', '/bookings', booking)!;
    keys.settleAttempt('/bookings', there);
    keys.settleAttempt('/hotels'); // something else was saved after it
    vi.advanceTimersByTime(20 * MINUTE);
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).toBe(there);
  });

  it('counts as a new record when the form was filled in afterwards', () => {
    const first = keys.idempotencyKeyFor('post', '/bookings', booking)!;
    keys.settleAttempt('/bookings', first);
    vi.advanceTimersByTime(MINUTE);
    const later = field();
    unsaved.rememberField(later);
    later.value = 'Bilal';
    expect(keys.idempotencyKeyFor('post', '/bookings', booking)).not.toBe(first);
  });
});

describe('typed text that is not saved', () => {
  it('is noticed until it is saved, put back or gone from the page', () => {
    const name = field('Bilal');
    unsaved.rememberField(name);
    expect(unsaved.hasTypedText()).toBe(false);
    name.value = 'Bilal Khan';
    expect(unsaved.hasTypedText()).toBe(true);
    unsaved.savedTyped('/notifications/read-all');
    expect(unsaved.hasTypedText()).toBe(true);
    unsaved.savedTyped('/pilgrims/t1');
    expect(unsaved.hasTypedText()).toBe(false);
    name.value = 'Bilal';
    expect(unsaved.hasTypedText()).toBe(true);
    name.isConnected = false;
    expect(unsaved.hasTypedText()).toBe(false);
  });

  it('includes a chosen file and leaves out searching', () => {
    const search = field('', { matches: () => true });
    unsaved.rememberField(search);
    search.value = 'bus';
    expect(unsaved.hasTypedText()).toBe(false);
    const file = field('', { type: 'file', files: { length: 1 } });
    unsaved.noteChange(file);
    expect(unsaved.hasTypedText()).toBe(true);
  });

  it('counts text in a panel without a form, but not a choice that takes effect at once', () => {
    const inPanel = (text: boolean) => field('', {
      matches: (selector: string) => selector === 'input, textarea, select' || (text && selector.startsWith('textarea')),
      closest: (selector: string) => (selector.split(', ').includes('main') ? {} : null),
    });
    const sort = inPanel(false);
    unsaved.rememberField(sort);
    sort.value = 'newest';
    expect(unsaved.hasTypedText()).toBe(false);
    const note = inPanel(true);
    unsaved.rememberField(note);
    note.value = 'Bus leaves at 6';
    expect(unsaved.hasTypedText()).toBe(true);
  });

  it('in a panel without a form, is saved only by what was sent with it', () => {
    const reply = field('', {
      matches: (selector: string) => selector === 'input, textarea, select' || selector.startsWith('textarea'),
      closest: (selector: string) => (selector.split(', ').includes('main') ? {} : null),
    });
    unsaved.rememberField(reply);
    reply.value = 'Yes, for 40 people. \nCall Us';
    const photo = new FormData();
    photo.append('file', new Blob(['x']));
    for (const other of [undefined, { liked: true }, photo, { body: 'Yes, for 40 people.' }]) unsaved.savedTyped('/social/posts/p1/like', other);
    expect(unsaved.hasTypedText()).toBe(true);
    unsaved.savedTyped('/inquiries/q1/respond', { response: 'Yes, for 40 people. \ncall us', tags: ['a'] });
    expect(unsaved.hasTypedText()).toBe(false);
  });

  it('counts a choice in a panel that is saved as a whole', () => {
    const status = field('LEAD', {
      matches: (selector: string) => selector === 'input, textarea, select',
      closest: (selector: string) => (selector.includes('[data-work]') ? {} : null),
    });
    unsaved.rememberField(status);
    status.value = 'BOOKED';
    expect(unsaved.hasTypedText()).toBe(true);
    unsaved.savedTyped('/pilgrims/t1', { status: 'BOOKED', notes: null });
    expect(unsaved.hasTypedText()).toBe(false);
  });
});

describe('what the API client does', () => {
  type Reply = { status?: number; data?: unknown; headers?: Record<string, string> } | 'lost';
  const token = (id: string) => `h.${btoa(JSON.stringify({ sub: 'u1', roles: ['X'], exp: 4e9, id }))}.s`;
  let sent: AxiosRequestConfig[];

  async function client(replies: (config: AxiosRequestConfig) => Reply) {
    vi.useRealTimers();
    vi.stubGlobal('window', { location: { pathname: '/bookings', search: '', href: '' } });
    vi.stubGlobal('sessionStorage', memoryStorage());
    const axios = (await import('axios')).default;
    const { apiClient } = await import('../lib/api');
    sent = [];
    const adapter = async (config: any) => {
      sent.push(config);
      const reply = replies(config);
      if (reply === 'lost') throw new axios.AxiosError('Network Error', 'ERR_NETWORK', config, {});
      const response = { status: 200, statusText: '', headers: {}, data: {}, ...reply, config } as any;
      if (response.status >= 400) throw new axios.AxiosError('failed', 'ERR_BAD_REQUEST', config, {}, response);
      return response;
    };
    apiClient.defaults.adapter = adapter;
    axios.defaults.adapter = adapter;
    return apiClient;
  }
  const keyOf = (config: AxiosRequestConfig) => (config.headers as any)['Idempotency-Key'];

  it('sends the same key again and says that a repeat is safe', async () => {
    let answers = 0;
    const api = await client(() => (answers++ ? {} : 'lost'));
    const { apiErrorMessage, MAYBE_SAVED } = await import('../lib/api-error');
    const failure = await api.post('/bookings', booking).catch((e) => e);
    expect(apiErrorMessage(failure)).toBe(MAYBE_SAVED);
    await api.post('/bookings', booking);
    expect(keyOf(sent[1])).toBe(keyOf(sent[0]));
  });

  it('does not promise that where no key protects the repeat', async () => {
    const api = await client(() => 'lost');
    const { apiErrorMessage, SERVER_UNREACHABLE } = await import('../lib/api-error');
    expect(apiErrorMessage(await api.put('/finance/invoices/i1', { notes: 'x' }).catch((e) => e))).toBe(SERVER_UNREACHABLE);
  });

  it('says that a save behind a gateway error is not confirmed, and keeps the server’s own reason', async () => {
    let reply: Reply = { status: 502, data: '<html>Bad gateway</html>' };
    const api = await client(() => reply);
    const { apiErrorMessage } = await import('../lib/api-error');
    expect(apiErrorMessage(await api.post('/bookings', booking).catch((e) => e), 'The booking could not be created.')).toBe('The server did not confirm this. Try again shortly: it will not be saved twice.');
    reply = { status: 400, data: { error: { message: 'No seats left.' } } };
    expect(apiErrorMessage(await api.post('/bookings', booking).catch((e) => e))).toBe('No seats left.');
  });

  it('puts the payment key in the body, where the server ties it to the payment', async () => {
    const api = await client(() => 'lost');
    const pay = { amountCents: 100, method: 'cash' };
    await api.post('/finance/invoices/i1/payments', { ...pay, expectedPaidCents: 0 }).catch(() => undefined);
    await api.post('/finance/invoices/i1/payments', { ...pay, expectedPaidCents: 100 }).catch(() => undefined);
    const [first, second] = sent.map((config) => JSON.parse(config.data));
    expect(first.idempotencyKey).toBeTruthy();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(keyOf(sent[0])).toBeUndefined();
  });

  it('keeps the page and finishes the save when the session ended with a form open', async () => {
    const ended = { status: 401, data: { error: { message: 'Unauthorized' } } };
    const api = await client((config) => ((config.headers as any)?.Authorization === `Bearer ${token('new')}` ? { data: { ok: true } } : ended));
    const { setToken } = await import('../lib/auth');
    const { onSignInAgain, signedInAgain } = await import('../lib/sign-in-again');
    setToken(token('old'));
    const shown: boolean[] = [];
    onSignInAgain((open) => shown.push(open));
    const name = field();
    unsaved.rememberField(name);
    name.value = 'Bilal';

    const save = api.post('/bookings', booking);
    await vi.waitFor(() => expect(shown).toEqual([true]));
    expect(window.location.href).toBe('');
    setToken(token('new'));
    signedInAgain(token('new'));
    expect((await save).data).toEqual({ ok: true });
    expect(shown).toEqual([true, false]);
    const saves = sent.filter((config) => config.url === '/bookings');
    expect(keyOf(saves[1])).toBe(keyOf(saves[0]));
  });

  it('goes to the sign-in page when nothing was typed', async () => {
    const api = await client(() => ({ status: 401, data: { error: { message: 'Unauthorized' } } }));
    const { setToken } = await import('../lib/auth');
    const { onSignInAgain } = await import('../lib/sign-in-again');
    setToken(token('old'));
    const shown: boolean[] = [];
    onSignInAgain((open) => shown.push(open));
    await api.get('/bookings').catch(() => undefined);
    expect(shown).toEqual([]);
    expect(window.location.href).toContain('/login?reason=session-expired');
  });
});

describe('an upload without an answer', () => {
  it('is looked up on the record before it is offered again', async () => {
    const { travelerUploadLanded } = await import('../lib/private-documents');
    const old = { id: 'd1', type: 'PASSPORT', fileName: 'old.pdf' };
    const fresh = { id: 'd2', type: 'PASSPORT', fileName: 'new.pdf' };
    const sentFile = { name: 'new.pdf', type: 'PASSPORT' };
    expect(travelerUploadLanded([old], [old, fresh], sentFile)).toBe(true);
    expect(travelerUploadLanded([old], [old], sentFile)).toBe(false);
    expect(travelerUploadLanded([old], undefined, sentFile)).toBe(false);
    expect(travelerUploadLanded([old, fresh], [old, fresh], sentFile)).toBe(false);
    expect(travelerUploadLanded([old], [fresh], { ...sentFile, replacesId: 'd1' })).toBe(true);
    expect(travelerUploadLanded([old], [old, fresh], { ...sentFile, replacesId: 'd1' })).toBe(false);
  });
});
