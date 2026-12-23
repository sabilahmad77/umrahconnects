import { createHash } from 'crypto';
import type { Request } from 'express';
import { readCookie, refreshCookieName } from './session-cookie';

/** Window of both refresh limits. */
export const REFRESH_WINDOW_MS = 5 * 60_000;
/** Refreshes one session (one refresh token) may make from one IP per window: the old per-IP rate. */
export const REFRESH_PER_TOKEN_LIMIT = 60;
/**
 * Ceiling per IP per window, across all sessions. High enough for a shared address
 * (a pilgrim group on hotel Wi-Fi, a carrier NAT, an office) where every person's app
 * refreshes on its own schedule; low enough to stop one host cycling stolen tokens.
 */
export const REFRESH_PER_IP_LIMIT = 600;

/**
 * Tracker for the refresh route's `account` throttler (R7): client IP + a hash of the refresh
 * token presented (body first, as the route reads it, then either cookie name). The raw token
 * never reaches the throttler's storage. A request with no token gets one shared bucket per IP.
 */
export function refreshTracker(req: Record<string, any>): string {
  const ip = req.clientIp ?? req.ip;
  const body = req.body?.refreshToken;
  const token =
    typeof body === 'string' && body
      ? body
      : readCookie(req as Request, refreshCookieName(true)) ?? readCookie(req as Request, refreshCookieName(false));
  const key = token ? createHash('sha256').update(token).digest('hex').slice(0, 32) : 'none';
  return `${ip}|rt:${key}`;
}
