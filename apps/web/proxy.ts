import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Identifies this web tier to the API on same-origin proxied calls.
 *
 * Browsers never talk to the API directly — they call `/proxy-api/*` on the web
 * origin and Next forwards it server-side. From the API's point of view every
 * request then arrives from the hosting platform's egress IP, so without a
 * forwarded client address the entire user base shares one rate-limit bucket
 * and per-IP lockout stops meaning anything.
 *
 * `rewrites()` in next.config cannot add request headers, which is why this has
 * to be a proxy (Next's name for middleware since version 16; it runs on Node.js).
 *
 * Where the trust comes from, precisely:
 *
 *  - The API ignores the forwarded address unless `X-UC-Proxy-Secret` matches
 *    its own `PROXY_SHARED_SECRET` (platform/api/src/bootstrap/client-ip.ts).
 *    That stops anything which reaches the API without going through this web
 *    tier from injecting an address.
 *  - The address itself must come from the platform, never from a header a
 *    browser controls. On Vercel that is `x-real-ip`: the edge overwrites it on
 *    every inbound request, and it is what Vercel's own `ipAddress()` helper
 *    reads now that `request.ip` is gone from Next. It is read only when
 *    VERCEL is set, because on any other host a client could send it.
 *  - Everywhere else the last `x-forwarded-for` entry is used, the one written
 *    by the proxy closest to this server. Earlier entries may be the client's
 *    own. A deployment with no proxy in front that writes this header lets a
 *    client choose its own rate-limit bucket, so do not expose `next start`
 *    directly. Vercel overwrites the header too, so this is also a safe
 *    fallback there.
 *
 * Headers a client supplied are dropped before anything is set, so a browser
 * can never present its own secret.
 *
 * With no secret configured (plain local development) this is a no-op and the
 * API falls back to the socket address.
 */
const PROXY_SECRET_HEADER = 'x-uc-proxy-secret';
const CLIENT_IP_HEADER = (process.env.CLIENT_IP_HEADER ?? 'x-vercel-forwarded-for').toLowerCase();

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);

  // Never let a caller supply either of these itself.
  headers.delete(PROXY_SECRET_HEADER);
  headers.delete(CLIENT_IP_HEADER);

  const secret = process.env.PROXY_SHARED_SECRET;
  if (secret) {
    const platformIp = process.env.VERCEL ? request.headers.get('x-real-ip')?.trim() : undefined;
    const forwarded = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
    const clientIp = platformIp || forwarded;
    if (clientIp) {
      headers.set(PROXY_SECRET_HEADER, secret);
      headers.set(CLIENT_IP_HEADER, clientIp);
    }
  }

  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Rewrites in next.config match any letter case, but this matcher does not, so
  // it spells out both cases to cover every request the rewrite forwards.
  matcher: ['/([pP][rR][oO][xX][yY]-[aA][pP][iI])/:path*'],
};
