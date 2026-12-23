// Auth utilities — JWT decode, role detection, dashboard routing

import { forgetInvitation } from './pending-invitation';
import { clearIdempotencyKeys } from './idempotency-key';
import { clearSessionData } from './session-data';
import { publishSession } from './session-channel';

export type UserRole =
  | 'OPERATOR_ADMIN'
  | 'OPERATOR_STAFF'
  | 'HOTEL_MANAGER'
  | 'HOTEL_OWNER'
  | 'TRANSPORT_MANAGER'
  | 'VISA_OFFICER'
  | 'COMPLIANCE_OFFICER'
  | 'FINANCE_MANAGER'
  | 'SUB_AGENT'
  | 'PILGRIM'
  | 'SUPER_ADMIN';

export interface DecodedToken {
  sub: string;
  email?: string;
  phone?: string;
  tenantId: string;
  tenantType: string;
  roles: string[];
  iat: number;
  exp: number;
}

export interface StoredUser {
  id: string;
  email: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  tenantType: string;
  roles: string[];
  dashboardType: DashboardType;
  displayName: string;
  permissions?: string[];
  emailVerified?: boolean;
  tenantStatus?: string;
  hasPassword?: boolean;
  /** Joined without being asked for the terms: the workspace asks first. */
  termsRequired?: boolean;
}

export type DashboardType =
  | 'operator'
  | 'hotel'
  | 'transport'
  | 'compliance'
  | 'finance'
  | 'pilgrim'
  | 'admin';

// ─── Cookie helpers ────────────────────────────────────────────────────────────

function setCookie(name: string, value: string, days = 7) {
  if (typeof document === 'undefined') return;
  const expires = new Date(Date.now() + days * 864e5).toUTCString();
  // Secure whenever the page itself is served over HTTPS, so the token never rides a plain-HTTP request.
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax${secure}`;
}

function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : null;
}

function deleteCookie(name: string) {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;`;
}

// ─── Access token: this tab only ──────────────────────────────────────────────
//
// Held in memory and in this tab's sessionStorage (gone with the tab, never sent
// anywhere), and never in a cookie or localStorage: those outlive the session, reach
// every tab and, the cookie, ride along on every request. A tab without one restores
// it through the httpOnly refresh cookie (`refreshAccessToken` in lib/api.ts).
//
// sessionStorage rather than memory alone: a memory-only token makes every reload
// rotate the refresh token, and a reload that interrupts that rotation ends the
// session (POST /auth/refresh answers the second use of a just-rotated token with a
// 401 and clears the cookie; reproduced in scripts/journeys.mjs, session section).

const TOKEN_KEY = 'accessToken';
let tabToken: string | null = null;
let legacySwept = false;

/** Copies older builds left in shared storage must not stay there or be read back. */
function sweepLegacyTokens() {
  if (legacySwept || typeof window === 'undefined') return;
  legacySwept = true;
  deleteCookie(TOKEN_KEY);
  try { localStorage.removeItem(TOKEN_KEY); } catch {}
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  sweepLegacyTokens();
  if (tabToken) return tabToken;
  try { tabToken = sessionStorage.getItem(TOKEN_KEY); } catch {}
  return tabToken;
}

export function setToken(token: string) {
  // Module state on the server would be shared between requests.
  if (typeof window === 'undefined') return;
  sweepLegacyTokens();
  tabToken = token;
  try { sessionStorage.setItem(TOKEN_KEY, token); } catch {}
}

export function clearToken() {
  tabToken = null;
  deleteCookie(TOKEN_KEY);
  try { localStorage.removeItem(TOKEN_KEY); } catch {}
  try { sessionStorage.removeItem(TOKEN_KEY); } catch {}
}

// ─── User storage (cookie-primary) ────────────────────────────────────────────

export function getStoredUser(): StoredUser | null {
  if (typeof window === 'undefined') return null;
  try {
    // Try cookie first, then localStorage
    const raw = getCookie('currentUser') || localStorage.getItem('currentUser');
    return raw ? (JSON.parse(raw) as StoredUser) : null;
  } catch {
    return null;
  }
}

export function setStoredUser(user: StoredUser) {
  const json = JSON.stringify(user);
  setCookie('currentUser', json, 7);
  try { localStorage.setItem('currentUser', json); } catch {}
}

/**
 * Ends the session on this device. `expired` says that it ended by itself rather than by signing
 * out: the same person usually signs in again, so saves without an answer stay known.
 */
export function clearAuth({ announce = true, expired = false }: { announce?: boolean; expired?: boolean } = {}) {
  clearToken();
  deleteCookie('currentUser');
  // The refresh token is an httpOnly cookie the API clears on logout; this only
  // sweeps up values older builds left behind in localStorage.
  try { localStorage.removeItem('refreshToken'); } catch {}
  try { localStorage.removeItem('currentUser'); } catch {}
  // Nothing the ended session fetched or submitted may outlive it on this device.
  clearSessionData();
  clearIdempotencyKeys({ keepUnanswered: expired });
  forgetInvitation();
  // Other tabs hold their own copy of the access token and would stay signed in until it expired.
  if (announce) publishSession(expired ? { type: 'signed-out', expired } : { type: 'signed-out' });
}

// ─── JWT utilities ────────────────────────────────────────────────────────────

/** Decode a JWT payload without verifying signature (client-side only). */
export function decodeJwt(token: string): DecodedToken | null {
  try {
    if (token.startsWith('demo.') || token.split('.').length !== 3) return null;
    const [, payload] = token.split('.');
    const decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0))));
    if (typeof decoded.sub !== 'string' || !Array.isArray(decoded.roles) || !decoded.roles.every((role: unknown) => typeof role === 'string') || typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) return null;
    return decoded as DecodedToken;
  } catch {
    return null;
  }
}

/** Map server roles to dashboard type. */
export function inferDashboardType(roles: string[]): DashboardType {
  const r = roles.map((s) => s.toUpperCase());
  if (r.some((x) => x.includes('SUPER_ADMIN'))) return 'admin';
  if (r.some((x) => x.includes('HOTEL'))) return 'hotel';
  if (r.some((x) => x.includes('TRANSPORT'))) return 'transport';
  if (r.some((x) => x.includes('COMPLIANCE') || x.includes('VISA'))) return 'compliance';
  if (r.some((x) => x.includes('FINANCE'))) return 'finance';
  if (r.some((x) => x.includes('PILGRIM'))) return 'pilgrim';
  return 'operator';
}

export function isTokenExpired(token: string): boolean {
  const decoded = decodeJwt(token);
  if (!decoded) return true;
  return decoded.exp * 1000 <= Date.now();
}
