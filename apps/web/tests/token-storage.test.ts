/**
 * Red-team W2: the access token stays in the tab that received it. It used to sit
 * in a 7-day JS-readable cookie and localStorage as well, reaching every tab,
 * outliving the session and riding along on every request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
}

function fakeDocument() {
  const jar = new Map<string, string>();
  return {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(line: string) {
      const [pair, ...attrs] = line.split('; ');
      const [k, v] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
      if (attrs.some((a) => /^expires=Thu, 01 Jan 1970/.test(a))) jar.delete(k);
      else jar.set(k, v);
    },
  };
}

class FakeChannel {
  static sent: unknown[] = [];
  addEventListener() {}
  removeEventListener() {}
  postMessage(message: unknown) {
    FakeChannel.sent.push(message);
  }
}

// Importing the API client fresh per test is slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000 });

const jwt = (sub: string, exp = 4_102_444_800) => `h.${btoa(JSON.stringify({ sub, roles: ['X'], tenantId: 't', tenantType: 'x', iat: 1, exp }))}.s`;

describe('access token storage', () => {
  beforeEach(() => {
    vi.resetModules();
    FakeChannel.sent = [];
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('location', { href: 'http://localhost/', protocol: 'http:', pathname: '/', search: '' });
    vi.stubGlobal('document', fakeDocument());
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    vi.stubGlobal('BroadcastChannel', FakeChannel);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('never writes the token to a cookie or localStorage', async () => {
    const { getToken, setToken } = await import('../lib/auth');
    setToken('tok-1');
    expect(getToken()).toBe('tok-1');
    expect(document.cookie).not.toContain('accessToken');
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(sessionStorage.getItem('accessToken')).toBe('tok-1');
  });

  it('sweeps copies older builds left in shared storage and does not trust them', async () => {
    document.cookie = 'accessToken=old-cookie; path=/';
    localStorage.setItem('accessToken', 'old-local');
    const { getToken } = await import('../lib/auth');
    expect(getToken()).toBeNull();
    expect(document.cookie).not.toContain('accessToken');
    expect(localStorage.getItem('accessToken')).toBeNull();
  });

  it('survives a reload of this tab, through its own session storage only', async () => {
    (await import('../lib/auth')).setToken('tok-2');
    vi.resetModules();
    expect((await import('../lib/auth')).getToken()).toBe('tok-2');
  });

  it('ending the session clears every copy and tells the other tabs once', async () => {
    const { clearAuth, getToken, setToken } = await import('../lib/auth');
    setToken('tok-3');
    clearAuth();
    expect(getToken()).toBeNull();
    expect(sessionStorage.getItem('accessToken')).toBeNull();
    expect(FakeChannel.sent).toEqual([{ type: 'signed-out' }]);
    FakeChannel.sent = [];
    clearAuth({ announce: false });
    expect(FakeChannel.sent).toEqual([]);
  });

  it('announces a new sign-in so tabs of the previous account do not keep its token', async () => {
    const { apiClient } = await import('../lib/api');
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { data: { id: 'u1', roles: ['X'], permissions: [], tenant: { id: 't' } } } } as never);
    const { acceptSession } = await import('../lib/session');
    await acceptSession(jwt('u1'));
    expect(FakeChannel.sent).toContainEqual({ type: 'signed-in', sub: 'u1' });
  });
});

describe('refresh across tabs', () => {
  beforeEach(() => {
    vi.resetModules();
    FakeChannel.sent = [];
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('location', { href: 'http://localhost/', protocol: 'http:', pathname: '/', search: '' });
    vi.stubGlobal('document', fakeDocument());
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    vi.stubGlobal('BroadcastChannel', FakeChannel);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('holds the cross-tab lock for the whole refresh and shares the new token', async () => {
    const order: string[] = [];
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, _options: unknown, fn: () => Promise<unknown>) => {
          order.push(`lock:${name}`);
          const out = await fn();
          order.push('unlock');
          return out;
        },
      },
    });
    const axios = (await import('axios')).default;
    vi.spyOn(axios, 'post').mockImplementation(async () => {
      order.push('refresh');
      return { data: { data: { accessToken: jwt('u1') } } };
    });
    const { refreshAccessToken } = await import('../lib/api');
    const token = await refreshAccessToken();
    expect(order).toEqual(['lock:uc:session-refresh', 'refresh', 'unlock']);
    expect(FakeChannel.sent).toEqual([{ type: 'token', token }]);
  });

  it('does not rotate again when another tab refreshed while this one waited for the lock', async () => {
    const shared = jwt('u1');
    const auth = await import('../lib/auth');
    auth.setToken(jwt('u1', 1));
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, _options: unknown, fn: () => Promise<unknown>) => {
          // The peer's message arrives during the wait.
          auth.setToken(shared);
          return fn();
        },
      },
    });
    const axios = (await import('axios')).default;
    const post = vi.spyOn(axios, 'post');
    const { refreshAccessToken } = await import('../lib/api');
    expect(await refreshAccessToken()).toBe(shared);
    expect(post).not.toHaveBeenCalled();
  });

  it('tells a refused session from one the API could not answer for', async () => {
    const { isTransientFailure } = await import('../lib/api');
    expect(isTransientFailure({ response: { status: 401 } })).toBe(false);
    expect(isTransientFailure({ response: { status: 403 } })).toBe(false);
    expect(isTransientFailure(new Error('Your account workspace is not ready.'))).toBe(false);
    expect(isTransientFailure({ response: { status: 429 } })).toBe(true);
    expect(isTransientFailure({ response: { status: 503 } })).toBe(true);
    expect(isTransientFailure({ request: {}, message: 'Network Error' })).toBe(true);
  });

  it('a transient refresh failure is not reported as a refused session', async () => {
    vi.stubGlobal('navigator', {});
    const axios = (await import('axios')).default;
    vi.spyOn(axios, 'post').mockRejectedValue({ response: { status: 503 } });
    const { refreshAccessToken, refreshFailureWasTransient } = await import('../lib/api');
    expect(await refreshAccessToken()).toBeNull();
    expect(refreshFailureWasTransient()).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    vi.mocked(axios.post).mockRejectedValue({ response: { status: 401 } });
    expect(await refreshAccessToken()).toBeNull();
    expect(refreshFailureWasTransient()).toBe(false);
  });

  it('a request waits for a refresh under way instead of going out with no token', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, fn: () => Promise<unknown>) => fn() } });
    let finish!: (value: unknown) => void;
    const axios = (await import('axios')).default;
    vi.spyOn(axios, 'post').mockImplementation(() => new Promise((r) => { finish = r; }) as never);
    const { apiClient, refreshAccessToken } = await import('../lib/api');
    const auth: string[] = [];
    void refreshAccessToken();
    const request = apiClient.get('/auth/me', {
      adapter: async (config: any) => {
        auth.push(String(config.headers.Authorization));
        return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
      },
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(auth).toEqual([]);
    const fresh = jwt('u1');
    finish({ data: { data: { accessToken: fresh } } });
    await request;
    expect(auth).toEqual([`Bearer ${fresh}`]);
  });
});

describe('refresh turns without Web Locks', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('location', { href: 'http://localhost/', protocol: 'http:', pathname: '/', search: '' });
    vi.stubGlobal('document', fakeDocument());
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    vi.stubGlobal('navigator', {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits for a lease another tab holds, then releases its own', async () => {
    const { withSessionLock } = await import('../lib/api');
    localStorage.setItem('uc:session-refresh', `${Date.now() + 150}|other-tab`);
    let ranAt = 0;
    const started = Date.now();
    await withSessionLock(async () => {
      ranAt = Date.now();
      expect(localStorage.getItem('uc:session-refresh')).toMatch(/\|/);
      expect(localStorage.getItem('uc:session-refresh')).not.toContain('other-tab');
    });
    expect(ranAt - started).toBeGreaterThanOrEqual(100);
    expect(localStorage.getItem('uc:session-refresh')).toBeNull();
  });

  it('never runs two turns at once in one browser', async () => {
    const { withSessionLock } = await import('../lib/api');
    let running = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 4 }, () =>
        withSessionLock(async () => {
          running += 1;
          most = Math.max(most, running);
          await new Promise((r) => setTimeout(r, 20));
          running -= 1;
        }),
      ),
    );
    expect(most).toBe(1);
  });
});
