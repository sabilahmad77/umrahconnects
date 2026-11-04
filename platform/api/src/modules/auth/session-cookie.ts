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
 * pass for one: it sends `Origin` on every POST and page scripts cannot remove it,
 * so an XSS payload that adds the header still never sees a refresh token.
 */
export function isNativeClient(req: Request): boolean {
  return req.headers?.['x-uc-client'] === 'native' && !req.headers?.origin;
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
