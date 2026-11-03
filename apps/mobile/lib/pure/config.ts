/**
 * API base URL resolution. Pure (no React Native imports) so it can be unit tested with node.
 *
 * Sources, in order: EXPO_PUBLIC_API_URL (inlined by Expo at build time), then app.json
 * `expo.extra.apiUrl`. A release build never falls back to anything: a missing, local or
 * temporary-tunnel URL is a configuration error the app shows on a dedicated screen.
 */
export const DEV_DEFAULT_API_URL = 'http://localhost:4000/api/v1';

export type ApiConfig =
  | { ok: true; apiUrl: string; webUrl: string | null; source: 'env' | 'extra' | 'dev-default' }
  | { ok: false; reason: string };

/** Hosts that only exist on a developer machine or emulator. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '10.0.2.2', '[::1]', '::1']);

/** Temporary tunnel domains: the URL changes on every restart, so a build pointing at one is orphaned. */
const TUNNEL_SUFFIXES = ['trycloudflare.com', 'ngrok.io', 'ngrok-free.app', 'ngrok.app', 'ngrok.dev', 'loca.lt', 'exp.direct'];

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().replace(/\/+$/, '');
  return v ? v : null;
}

function hostOf(url: string): string | null {
  const match = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : null;
}

/** Why a URL may not be used by a release build, or null when it is acceptable. */
export function releaseProblem(url: string): string | null {
  const host = hostOf(url);
  if (!host) return `"${url}" is not an http(s) URL.`;
  if (!/^https:\/\//i.test(url)) return 'Release builds must use an https:// API URL.';
  if (LOCAL_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.localhost')) {
    return `"${host}" only exists on a development machine.`;
  }
  if (TUNNEL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    return `"${host}" is a temporary tunnel address that changes on every restart.`;
  }
  return null;
}

export function resolveApiConfig(input: {
  envUrl?: unknown;
  extraUrl?: unknown;
  envWebUrl?: unknown;
  extraWebUrl?: unknown;
  isDev: boolean;
}): ApiConfig {
  const fromEnv = clean(input.envUrl);
  const fromExtra = clean(input.extraUrl);
  const url = fromEnv ?? fromExtra;
  const source = fromEnv ? 'env' : fromExtra ? 'extra' : null;
  const webCandidate = clean(input.envWebUrl) ?? clean(input.extraWebUrl);

  if (!url || !source) {
    if (input.isDev) return { ok: true, apiUrl: DEV_DEFAULT_API_URL, webUrl: webCandidate, source: 'dev-default' };
    return { ok: false, reason: 'No API URL was configured for this build (EXPO_PUBLIC_API_URL or expo.extra.apiUrl).' };
  }
  if (!hostOf(url)) return { ok: false, reason: `"${url}" is not an http(s) URL.` };
  if (!input.isDev) {
    const problem = releaseProblem(url);
    if (problem) return { ok: false, reason: problem };
  }
  // The web URL is only used to open pages in the browser; an unusable one is dropped, never fatal.
  const webUrl = webCandidate && (input.isDev || !releaseProblem(webCandidate)) ? webCandidate : null;
  return { ok: true, apiUrl: url, webUrl, source };
}
