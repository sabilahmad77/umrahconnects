import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { allowedOrigins, isAllowedOrigin } from '../../bootstrap/allowed-origins';

type Origins = ReturnType<typeof allowedOrigins>;

/**
 * Whether a request to a session-minting or session-ending route (login, register,
 * Google exchange, refresh, logout) came from one of our own pages or a non-browser
 * client (R6). SameSite=Lax already keeps the refresh cookie off cross-site POSTs, but
 * login CSRF (signing a victim into the attacker's account) and forced logout need no
 * cookie, so the origin itself is checked:
 *
 * - `Origin` present: it must be an allowed origin (CORS_ORIGINS, WEB_URL, CORS_ORIGIN_REGEX).
 * - `Origin: null` (a page served with Referrer-Policy: no-referrer, e.g. /reset-password):
 *   allowed only when the browser also says `Sec-Fetch-Site: same-origin`.
 * - No `Origin`: browsers always send it on POST, so this is a native app, a server, or a
 *   test client. Refused only when `Sec-Fetch-Site` says the request is cross-site.
 */
export function isSameSiteRequest(req: Request, origins: Origins): boolean {
  const origin = header(req, 'origin');
  const site = header(req, 'sec-fetch-site');
  if (origin !== undefined && origin !== 'null') return isAllowedOrigin(origin, origins);
  if (origin === 'null') return site === 'same-origin';
  return site === undefined || site === 'same-origin' || site === 'none';
}

function header(req: Request, name: string): string | undefined {
  const v = req.headers?.[name];
  const s = Array.isArray(v) ? v[0] : v;
  return s === undefined ? undefined : s.trim();
}

@Injectable()
export class SameSiteGuard implements CanActivate {
  private readonly origins: Origins;

  constructor(config: ConfigService) {
    this.origins = allowedOrigins(config);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (isSameSiteRequest(req, this.origins)) return true;
    throw new ForbiddenException({
      code: 'CROSS_SITE_REQUEST',
      message: 'This request must come from the Umrah Connect site or app',
    });
  }
}
