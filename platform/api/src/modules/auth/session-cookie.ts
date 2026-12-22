import type { Request, Response } from 'express';

/**
 * Refresh-token cookie. httpOnly (never readable by page scripts), SameSite=Lax,
 * Secure in production, Path=/ because the browser reaches the API through the
 * web origin's /proxy-api rewrite. `__Host-` prefix in production pins it to the
 * exact host.
 */
export function refreshCookieName(secure: boolean) {
  return secure ? '__Host-uc_rt' : 'uc_rt';
}

/**
 * A native app has no httpOnly cookie to protect its refresh token; it keeps the
 * token in the device keychain and needs it in the response body. A browser cannot
 * pass for one: it sends `Origin` on every POST and `Sec-Fetch-Site`/`Sec-Fetch-Mode`
 * on every request, and page scripts can remove none of them, so an XSS payload that
 * adds the header still never sees a refresh token (R9).
 */
export function isNativeClient(req: Request): boolean {
  const h = req.headers ?? {};
  return h['x-uc-client'] === 'native' && !h.origin && !h['sec-fetch-site'] && !h['sec-fetch-mode'];
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers?.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function setCookie(res: Response, name: string, value: string, opts: { maxAgeMs: number; secure: boolean }) {
  res.cookie(name, value, {
    httpOnly: true,
    secure: opts.secure,
    sameSite: 'lax',
    path: '/',
    maxAge: opts.maxAgeMs,
  });
}

export function clearCookie(res: Response, name: string, secure: boolean) {
  res.clearCookie(name, { httpOnly: true, secure, sameSite: 'lax', path: '/' });
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SessionDelivery {
  /** Production: Secure cookie named `__Host-uc_rt`. */
  secure: boolean;
  refreshTtlSeconds: number;
  /** AUTH_REFRESH_TOKEN_IN_BODY; production refuses to boot unless it is false. */
  refreshInBody: boolean;
}

/**
 * The one place a new session reaches the client (login, register, refresh, Google,
 * OTP, onboarding). A browser gets the refresh token only as the httpOnly cookie; a
 * native app gets it only in the body. A native response also clears any refresh cookie
 * the app's HTTP stack sent back: React Native replays stored cookies, and onboarding
 * used to set one on every client (R10), so stale ones can sit in an app's cookie store.
 */
export function deliverSession(
  req: Request,
  res: Response,
  tokens: SessionTokens,
  opts: SessionDelivery,
): Pick<SessionTokens, 'accessToken' | 'expiresIn'> & { refreshToken?: string } {
  const name = refreshCookieName(opts.secure);
  const native = isNativeClient(req);
  if (native) {
    if (readCookie(req, name) !== undefined) clearCookie(res, name, opts.secure);
  } else {
    setCookie(res, name, tokens.refreshToken, { maxAgeMs: opts.refreshTtlSeconds * 1000, secure: opts.secure });
  }
  const body: Pick<SessionTokens, 'accessToken' | 'expiresIn'> & { refreshToken?: string } = {
    accessToken: tokens.accessToken,
    expiresIn: tokens.expiresIn,
  };
  if (native || opts.refreshInBody) body.refreshToken = tokens.refreshToken;
  return body;
}
