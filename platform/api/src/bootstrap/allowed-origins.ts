import type { ConfigService } from '@nestjs/config';

const DEV_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];

/**
 * The browser origins this API serves: CORS_ORIGINS + WEB_URL (+ local dev origins outside
 * production), and an optional CORS_ORIGIN_REGEX. CORS and the auth routes' cross-site guard
 * (modules/auth/same-site.guard.ts) both read this one list.
 */
export function allowedOrigins(config: ConfigService): { list: string[]; pattern?: RegExp } {
  const production = config.get<string>('NODE_ENV') === 'production';
  const configured = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o && o !== '*');
  const web = config.get<string>('WEB_URL')?.replace(/\/+$/, '');
  const list = [...new Set([...configured, ...(web ? [web] : []), ...(production ? [] : DEV_ORIGINS)])];
  const rawPattern = config.get<string>('CORS_ORIGIN_REGEX');
  return { list, pattern: rawPattern ? new RegExp(rawPattern) : undefined };
}

export function isAllowedOrigin(origin: string, origins: { list: string[]; pattern?: RegExp }): boolean {
  const normalized = origin.replace(/\/+$/, '');
  return origins.list.includes(normalized) || !!origins.pattern?.test(normalized);
}
