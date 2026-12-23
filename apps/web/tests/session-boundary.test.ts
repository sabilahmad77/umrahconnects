import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../lib/api';
import { clearAuth } from '../lib/auth';
import { idempotencyKeyFor } from '../lib/idempotency-key';
import { acceptSession } from '../lib/session';
import { onSessionBoundary } from '../lib/session-data';

/**
 * W1: query keys carry no account, so the cache must be emptied at every
 * session boundary — or the next person to sign in on a tab sees the previous
 * organization's data. W3: remembered submit attempts must not hold request
 * bodies (passport numbers) and must not outlive the session.
 */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as unknown as Storage;
}

function token(sub: string) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256' })}.${b64({ sub, roles: ['OPERATOR_ADMIN'], tenantId: 't', tenantType: 'OPERATOR', iat: 1, exp: 4102444800 })}.sig`;
}

const profile = (id: string) => ({
  data: { data: { id, roles: ['OPERATOR_ADMIN'], permissions: ['crm:pilgrim:read'], tenant: { id: `tenant-${id}`, name: 'Org', type: 'OPERATOR', status: 'ACTIVE' } } },
});

describe('session boundaries empty per-account data', () => {
  let queryClient: QueryClient;
  let unregister: () => void;

  beforeEach(() => {
    (globalThis as any).localStorage = memoryStorage();
    queryClient = new QueryClient();
    unregister = onSessionBoundary(() => queryClient.clear());
    queryClient.setQueryData(['pilgrims'], [{ id: 'previous-tenant-pilgrim' }]);
  });
  afterEach(() => {
    unregister();
    vi.restoreAllMocks();
    delete (globalThis as any).localStorage;
  });

  it('a session that ends (logout, expiry, refused refresh) leaves no cached query behind', () => {
    clearAuth();
    expect(queryClient.getQueryData(['pilgrims'])).toBeUndefined();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it('a new sign-in starts from an empty cache before the new account is loaded', async () => {
    let cachedWhenProfileLoaded: unknown = 'not called';
    vi.spyOn(apiClient, 'get').mockImplementation(async () => {
      cachedWhenProfileLoaded = queryClient.getQueryData(['pilgrims']);
      return profile('next-user');
    });
    const user = await acceptSession(token('next-user'));
    expect(user.id).toBe('next-user');
    expect(cachedWhenProfileLoaded).toBeUndefined();
  });

  it('remembered submit attempts hold a digest, not the body, and are dropped when the session ends', () => {
    const key = idempotencyKeyFor('post', '/pilgrims', { firstName: 'Sara', passportNumber: 'P1234567' });
    expect(key).toBeTruthy();
    const names = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '');
    const stored = names.map((n) => n + (localStorage.getItem(n) ?? '')).join('\n');
    expect(names.some((n) => n.startsWith('uc:idem:'))).toBe(true);
    expect(stored).not.toContain('P1234567');
    expect(stored).not.toContain('/pilgrims');
    // Same attempt, same key, until the session ends.
    expect(idempotencyKeyFor('post', '/pilgrims', { firstName: 'Sara', passportNumber: 'P1234567' })).toBe(key);
    clearAuth();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15_000); // nobody signs out, in again and refills a form faster
    expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((n) => n?.startsWith('uc:idem:'))).toHaveLength(0);
    expect(idempotencyKeyFor('post', '/pilgrims', { firstName: 'Sara', passportNumber: 'P1234567' })).not.toBe(key);
  });
});
