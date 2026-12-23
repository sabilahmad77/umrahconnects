/**
 * Reading the answer to `POST /auth/refresh`.
 *
 * Refresh tokens rotate: a successful refresh revokes the token that was sent. An answer
 * without a new refresh token is therefore treated as a rejection, never as "keep the old
 * one", because the old one is already spent and would only fail (or end the session) later.
 *
 * Pure (no React Native imports) so it can be unit tested with node.
 */
export type RefreshAnswer =
  | { ok: true; accessToken: string; refreshToken: string }
  | { ok: false; reason: 'no-access-token' | 'no-refresh-token' };

export function readRefreshAnswer(body: unknown): RefreshAnswer {
  const data = (body as { data?: { accessToken?: unknown; refreshToken?: unknown } } | null)?.data;
  if (!data || typeof data.accessToken !== 'string' || !data.accessToken) return { ok: false, reason: 'no-access-token' };
  if (typeof data.refreshToken !== 'string' || !data.refreshToken) return { ok: false, reason: 'no-refresh-token' };
  return { ok: true, accessToken: data.accessToken, refreshToken: data.refreshToken };
}
