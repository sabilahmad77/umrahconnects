#!/usr/bin/env node
/**
 * Route + link crawler for the web app.
 *
 * For the signed-out visitor and for every demo account in
 * platform/api/prisma/scripts/seed-demo-roles.ts (one per role), it signs in
 * through the real login form, opens every page route found under app/, fills
 * dynamic segments with real IDs (first from links the role's own pages
 * render, then from the API with the role's token, then from any earlier role
 * — which doubles as a cross-tenant / cross-role probe), and records:
 *
 *   - HTTP status of the document, server (5xx) API responses
 *   - uncaught page errors, console errors, hydration errors
 *   - the Next dev error overlay, the app error boundary
 *   - blank screens and loading states that never resolve
 *   - whether a workspace page was allowed, deliberately denied, or redirected
 *   - every internal <a href> rendered, then checks each target resolves to a
 *     real route (no 404, no `undefined`/`null` ids)
 *
 * It also checks that an expired session lands on the sign-in page with the
 * session-expired notice instead of a broken screen.
 *
 * Usage (from apps/web, with the API and a web server running):
 *
 *   CRAWL_PASSWORD=<demo password> node scripts/route-crawl.mjs
 *
 * Environment:
 *   CRAWL_BASE_URL      web origin (default http://localhost:3100)
 *   CRAWL_PASSWORD      password shared by the seeded demo accounts (required for signed-in passes)
 *   CRAWL_ROLES         comma list of labels to run, e.g. "anonymous,PILGRIM" (default: all)
 *   CRAWL_ROUTES        substring filter on route patterns
 *   CRAWL_CONCURRENCY   accounts crawled in parallel (default 3)
 *   CRAWL_OUT           report directory (default <tmp>/uc-route-crawl)
 *   CHROME_PATH         browser executable (default: installed Google Chrome)
 *   PLAYWRIGHT_CORE_PATH path to a playwright-core package (default: resolved
 *                       from node_modules, then the npx cache)
 *
 * Exit code 1 when any page or link fails.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_DIR = path.resolve(WEB_DIR, '../..');
const APP_DIR = path.join(WEB_DIR, 'app');
const SEED_FILE = path.join(REPO_DIR, 'platform/api/prisma/scripts/seed-demo-roles.ts');

const BASE = (process.env.CRAWL_BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '');
const PASSWORD = process.env.CRAWL_PASSWORD ?? '';
const ROLE_FILTER = process.env.CRAWL_ROLES ? process.env.CRAWL_ROLES.split(',').map((s) => s.trim()).filter(Boolean) : null;
const ROUTE_FILTER = process.env.CRAWL_ROUTES ?? '';
const CONCURRENCY = Math.max(1, Number(process.env.CRAWL_CONCURRENCY ?? 3));
const OUT_DIR = process.env.CRAWL_OUT ?? path.join(os.tmpdir(), 'uc-route-crawl');
const NAV_TIMEOUT = 90_000;

// ─── playwright-core resolution (no dependency added to the app) ──────────────
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [];
  if (process.env.PLAYWRIGHT_CORE_PATH) candidates.push(process.env.PLAYWRIGHT_CORE_PATH);
  candidates.push('playwright-core');
  const npxDir = path.join(os.homedir(), '.npm/_npx');
  if (fs.existsSync(npxDir)) {
    for (const entry of fs.readdirSync(npxDir)) {
      const candidate = path.join(npxDir, entry, 'node_modules/playwright-core');
      if (fs.existsSync(candidate)) candidates.push(candidate);
    }
  }
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      /* try the next one */
    }
  }
  throw new Error('playwright-core not found. Set PLAYWRIGHT_CORE_PATH or run `npx -y playwright-core --version` once.');
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(mac)) return mac;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) return p;
  return undefined;
}

// ─── Routes ───────────────────────────────────────────────────────────────────
function discoverRoutes({ filtered = true } = {}) {
  const routes = [];
  const walk = (dir, segments, workspace) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      const isGroup = /^\(.*\)$/.test(name);
      const nextSegments = isGroup ? segments : [...segments, name];
      walk(path.join(dir, name), nextSegments, workspace || name === '(dashboard)');
    }
    if (fs.existsSync(path.join(dir, 'page.tsx'))) {
      const pattern = '/' + segments.join('/');
      routes.push({ pattern: pattern === '/' ? '/' : pattern, workspace, dynamic: segments.some((s) => s.startsWith('[')) });
    }
  };
  walk(APP_DIR, [], false);
  return routes
    .filter((r) => !filtered || !ROUTE_FILTER || r.pattern.includes(ROUTE_FILTER))
    .sort((a, b) => Number(a.dynamic) - Number(b.dynamic) || a.pattern.localeCompare(b.pattern));
}

function patternRegex(pattern) {
  const body = pattern
    .split('/')
    .map((seg) => (seg.startsWith('[') ? '[^/]+' : seg.replace(/[.*+?^${}()|\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body}/?$`);
}

/** API list endpoints that hold IDs for a dynamic route, when no page linked one. */
const ID_SOURCES = {
  '/admin-tenants/[id]': ['/admin/tenants'],
  '/bookings/[id]': ['/bookings'],
  '/compliance/[id]': ['/compliance/visas'],
  '/finance/invoices/[id]': ['/finance/invoices'],
  '/groups/[id]': ['/groups'],
  '/hotels/[id]': ['/hotels'],
  '/marketplace/[id]': ['/marketplace/listings'],
  '/marketplace-preview/[id]': ['/marketplace/listings'],
  '/pilgrims/[id]': ['/pilgrims'],
  '/requests/[id]': ['/marketplace/requests/mine', '/marketplace/requests/open'],
  '/social/groups/[id]': ['/groups/mine', '/social/discover/groups'],
  '/transport/drivers/[id]': ['/transport/drivers'],
  '/transport/routes/[id]': ['/transport/routes'],
  '/transport/vehicles/[id]': ['/transport/vehicles'],
  '/visa-requests/[id]': ['/visa-requests'],
};

// ─── Accounts ─────────────────────────────────────────────────────────────────
function discoverAccounts() {
  const source = fs.readFileSync(SEED_FILE, 'utf8');
  const accounts = [];
  const re = /\{\s*email:\s*'([^']+)',\s*org:\s*([^,]+),\s*role:\s*'([A-Z_]+)'/g;
  let m;
  while ((m = re.exec(source))) accounts.push({ email: m[1], org: m[2].trim().replace(/'/g, ''), role: m[3] });
  const counts = {};
  for (const a of accounts) counts[a.role] = (counts[a.role] ?? 0) + 1;
  return accounts.map((a) => ({ ...a, label: counts[a.role] > 1 ? `${a.role}@${a.org}` : a.role }));
}

// ─── Page inspection ──────────────────────────────────────────────────────────
const HYDRATION = /hydrat|did not match|server rendered HTML|Text content does not match/i;
const IGNORED_CONSOLE = [/Download the React DevTools/i, /\[Fast Refresh\]/i, /\[HMR\]/i, /Failed to load resource/i];

/** True while the session gate or a page-level LoadingState (role="status" ending in "…") is on screen. */
function stillLoading() {
  const text = document.body?.innerText ?? '';
  if (/Checking your session…|Opening sign in…|Opening your workspace…/.test(text)) return true;
  const main = document.querySelector('#workspace-main') ?? document.querySelector('main');
  return [...(main?.querySelectorAll('[role="status"]') ?? [])].some((el) => /…\s*$/.test((el.textContent ?? '').trim()) && (main?.innerText ?? '').trim() === (el.textContent ?? '').trim());
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  // Under load (a cold dev server, several crawlers at once) data can take a while: wait for loading states to clear.
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const loading = await page.evaluate(stillLoading).catch(() => false);
    if (!loading) break;
    await page.waitForTimeout(400);
  }
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function inspect(page) {
  const loading = await page.evaluate(stillLoading).catch(() => false);
  const state = await page.evaluate(() => {
    const portal = document.querySelector('nextjs-portal');
    const overlay = portal?.shadowRoot?.querySelector('[data-nextjs-dialog], [data-nextjs-toast]');
    const overlayText = overlay ? (overlay.textContent ?? '').slice(0, 300) : '';
    const main = document.querySelector('#workspace-main') ?? document.querySelector('main') ?? document.body;
    const mainText = (main?.innerText ?? '').trim();
    const bodyText = (document.body?.innerText ?? '').trim();
    const links = [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? '');
    return {
      path: location.pathname,
      search: location.search,
      overlayText,
      denied: Boolean(document.querySelector('[data-access="denied"]')),
      errorBoundary: /This page could not load/.test(bodyText),
      notFound: /We couldn’t find that page\./.test(bodyText),
      loading: false,
      mainLength: mainText.length,
      h1: document.querySelector('h1')?.textContent?.trim().slice(0, 80) ?? '',
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      links,
    };
  });
  return { ...state, loading };
}

function internalLink(href) {
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) return null;
  if (/^https?:\/\//.test(href)) {
    try {
      const u = new URL(href);
      if (u.origin !== BASE) return null;
      href = u.pathname + u.search;
    } catch {
      return null;
    }
  }
  if (!href.startsWith('/')) return null;
  return href.split('#')[0];
}

async function visit(page, url, ctx) {
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  const apiDenied = [];
  const onConsole = (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (IGNORED_CONSOLE.some((r) => r.test(text))) return;
    consoleErrors.push(text.slice(0, 400));
  };
  const onPageError = (e) => pageErrors.push(String(e?.message ?? e).slice(0, 400));
  const onResponse = (r) => {
    const u = r.url();
    if (!u.startsWith(BASE)) return;
    const rel = u.slice(BASE.length);
    if (r.status() >= 500) serverErrors.push(`${r.status()} ${r.request().method()} ${rel.slice(0, 120)}`);
    else if (rel.startsWith('/proxy-api/') && (r.status() === 403 || r.status() === 404)) apiDenied.push(`${r.status()} ${r.request().method()} ${rel.slice(0, 120)}`);
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('response', onResponse);
  let status = 0;
  let navError = '';
  let state = null;
  try {
    let resp = null;
    for (let attempt = 0; ; attempt += 1) {
      try {
        resp = await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
        break;
      } catch (e) {
        // ERR_ABORTED: a client redirect (or a dev-server reload) replaced the navigation; retry once, then judge where it landed.
        if (!/ERR_ABORTED|frame was detached/i.test(String(e?.message)) || attempt >= 1) throw e;
        await page.waitForTimeout(1_000);
      }
    }
    status = resp?.status() ?? 0;
    await settle(page);
    state = await inspect(page);
  } catch (e) {
    navError = String(e?.message ?? e).split('\n')[0];
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('response', onResponse);
  }
  const hydration = [...consoleErrors, ...pageErrors].filter((t) => HYDRATION.test(t));
  const issues = [];
  if (navError) issues.push(`navigation: ${navError}`);
  if (status >= 400 && !(state?.notFound && ctx.expectNotFound)) issues.push(`http ${status}`);
  if (pageErrors.length) issues.push(`page error: ${pageErrors[0]}`);
  if (hydration.length) issues.push(`hydration: ${hydration[0]}`);
  if (consoleErrors.length && !hydration.length) issues.push(`console: ${consoleErrors[0]}`);
  if (serverErrors.length) issues.push(`server: ${serverErrors.join('; ')}`);
  if (state?.overlayText) issues.push(`dev overlay: ${state.overlayText}`);
  if (state?.errorBoundary) issues.push('error boundary rendered');
  if (state?.loading) issues.push('stuck on loading state');
  if (state && !state.loading && state.mainLength < 20) issues.push('blank screen');
  if (state?.notFound && !ctx.expectNotFound) issues.push('rendered not-found');
  if (ctx.expectLogin && state && !state.path.startsWith('/login')) issues.push(`expected redirect to /login, stayed on ${state.path}`);
  const outcome = !state ? 'error' : state.path.startsWith('/login') && !url.startsWith('/login') ? 'login-redirect' : state.denied ? 'denied' : state.path !== url.split('?')[0] ? `redirect:${state.path}` : 'allowed';
  return {
    url,
    status,
    outcome,
    h1: state?.h1 ?? '',
    issues,
    consoleErrors,
    pageErrors,
    serverErrors,
    apiDenied: outcome === 'allowed' ? apiDenied : [],
    overflowX: state?.overflowX ?? false,
    links: state ? state.links.map(internalLink).filter(Boolean) : [],
  };
}

// ─── Sign in ──────────────────────────────────────────────────────────────────
async function signIn(page, account) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
  // The submit button is enabled once the page has hydrated; typing earlier is lost to React state.
  await page.locator('form button[type="submit"]:not([disabled])').first().waitFor({ timeout: 60_000 });
  await page.fill('#signin-email', account.email);
  await page.fill('#signin-password', PASSWORD);
  await page.locator('form button[type="submit"]').first().click();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (!new URL(page.url()).pathname.startsWith('/login')) break;
    if (await page.locator('#signin-workspace').count()) {
      const value = await page.locator('#signin-workspace option:not([value=""])').first().getAttribute('value');
      await page.selectOption('#signin-workspace', value);
      await page.locator('form button[type="submit"]').first().click();
    }
    const alert = await page.locator('[role="alert"]').first().textContent({ timeout: 200 }).catch(() => null);
    if (alert && /fail|incorrect|invalid|locked|too many/i.test(alert)) throw new Error(`sign-in rejected: ${alert.trim()}`);
    await page.waitForTimeout(400);
  }
  if (new URL(page.url()).pathname.startsWith('/login')) throw new Error('sign-in did not leave /login');
  await settle(page);
  return new URL(page.url()).pathname;
}

function firstId(payload) {
  const seen = new Set();
  const dig = (v, depth) => {
    if (!v || depth > 4 || seen.has(v)) return null;
    if (typeof v === 'object') seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === 'object' && typeof item.id === 'string') return item.id;
      }
      return null;
    }
    if (typeof v === 'object') {
      for (const key of ['data', 'items', 'results', 'rows', 'tenants', 'listings', 'requests', 'groups']) {
        const found = dig(v[key], depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return dig(payload, 0);
}

async function apiId(page, endpoints) {
  for (const endpoint of endpoints) {
    const result = await page
      .evaluate(async (ep) => {
        const token = document.cookie.match(/(?:^|; )accessToken=([^;]*)/)?.[1];
        const headers = token ? { Authorization: `Bearer ${decodeURIComponent(token)}` } : {};
        const r = await fetch(`/proxy-api${ep}`, { headers, credentials: 'include' });
        if (!r.ok) return null;
        return r.json().catch(() => null);
      }, endpoint)
      .catch(() => null);
    const id = firstId(result);
    if (id) return id;
  }
  return null;
}

// ─── Crawl one account ────────────────────────────────────────────────────────
const sharedIds = {}; // pattern -> { id, from }
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

async function crawlAccount(browser, routes, account) {
  const anonymous = account === null;
  const label = anonymous ? 'anonymous' : account.label;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const results = [];
  let landing = null;
  try {
    if (!anonymous) landing = await signIn(page, account);
  } catch (e) {
    await context.close();
    return { label, landing: null, signInError: String(e.message ?? e), results };
  }
  const ownIds = {};
  const dynamicRegex = routes.filter((r) => r.dynamic).map((r) => ({ pattern: r.pattern, re: patternRegex(r.pattern) }));
  const recordLinks = (links) => {
    for (const link of links) {
      const p = link.split('?')[0];
      for (const d of dynamicRegex) {
        if (d.re.test(p) && !/\/(undefined|null|NaN)(\/|$)/.test(p)) {
          ownIds[d.pattern] ??= p;
          if (!sharedIds[d.pattern]) sharedIds[d.pattern] = { path: p, from: label };
        }
      }
    }
  };
  for (const route of routes) {
    // Signed-out visitors see everything; signed-in accounts see the workspace (public pages are covered signed-out).
    if (!anonymous && !route.workspace) continue;
    let url = route.pattern;
    let idSource = 'static';
    if (route.dynamic) {
      if (ownIds[route.pattern]) {
        url = ownIds[route.pattern];
        idSource = 'own-link';
      } else {
        const endpoints = ID_SOURCES[route.pattern];
        const id = endpoints ? await apiId(page, endpoints) : null;
        if (id) {
          url = route.pattern.replace(/\[[^\]]+\]/, id);
          idSource = 'own-api';
          if (!sharedIds[route.pattern]) sharedIds[route.pattern] = { path: url, from: label };
        } else if (sharedIds[route.pattern]) {
          url = sharedIds[route.pattern].path;
          idSource = `foreign:${sharedIds[route.pattern].from}`;
        } else if (anonymous) {
          results.push({ url: route.pattern, pattern: route.pattern, skipped: 'no id available', issues: [] });
          continue;
        } else {
          // No record of this kind exists: the page must still answer a missing record deliberately.
          url = route.pattern.replace(/\[[^\]]+\]/, MISSING_ID);
          idSource = 'missing-record';
        }
      }
    }
    const expectLogin = anonymous && route.workspace;
    const result = await visit(page, url, { expectLogin, expectNotFound: false });
    recordLinks(result.links);
    results.push({ pattern: route.pattern, idSource, ...result });
    process.stdout.write(`[${label}] ${result.issues.length ? 'FAIL' : 'ok  '} ${result.outcome.padEnd(16)} ${url}${result.issues.length ? '  — ' + result.issues[0].slice(0, 140) : ''}\n`);
  }

  // Expired session: a token the API rejects and no refresh cookie must land on sign-in, not a broken page.
  let expiredSession = null;
  if (!anonymous && landing) {
    await context.clearCookies();
    await page.evaluate(() => {
      const fake = 'eyJhbGciOiJIUzI1NiJ9.' + btoa(JSON.stringify({ sub: 'x', roles: ['X'], tenantId: 'x', tenantType: 'x', iat: 1, exp: 4102444800 })).replace(/=+$/, '') + '.invalid';
      document.cookie = `accessToken=${encodeURIComponent(fake)}; path=/`;
      localStorage.setItem('accessToken', fake);
      sessionStorage.setItem('accessToken', fake);
    });
    const r = await visit(page, landing, { expectLogin: true, expectNotFound: false });
    const finalUrl = new URL(page.url());
    expiredSession = { landing, finalPath: finalUrl.pathname, reason: finalUrl.searchParams.get('reason'), issues: r.issues };
    process.stdout.write(`[${label}] expired session → ${finalUrl.pathname}${finalUrl.search}\n`);
  }
  await context.close();
  return { label, landing, results, expiredSession };
}

// ─── Link verification ────────────────────────────────────────────────────────
async function verifyLinks(allRoutes, crawls) {
  const regexes = allRoutes.map((r) => patternRegex(r.pattern));
  const links = new Map(); // path -> Set(source)
  for (const crawl of crawls) {
    for (const r of crawl.results) {
      for (const link of r.links ?? []) {
        const p = link.split('?')[0];
        if (p.startsWith('/proxy-api/') || p.startsWith('/_next/')) continue;
        if (!links.has(p)) links.set(p, new Set());
        links.get(p).add(`${crawl.label} ${r.url}`);
      }
    }
  }
  const broken = [];
  for (const [p, sources] of links) {
    const bad = /\/(undefined|null|NaN)(\/|$)/.test(p);
    const known = regexes.some((re) => re.test(p));
    let status = null;
    if (!known || bad || p.startsWith('/uploads/')) {
      status = await fetch(BASE + p, { redirect: 'manual' })
        .then((r) => r.status)
        .catch(() => 0);
    }
    if (bad || (!known && (status === 404 || status === 0 || status >= 500)) || (p.startsWith('/uploads/') && status >= 400)) {
      broken.push({ link: p, status, sources: [...sources].slice(0, 5) });
    }
  }
  return { checked: links.size, broken };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const { chromium } = loadPlaywright();
  const routes = discoverRoutes();
  const accounts = discoverAccounts();
  const wanted = (label) => !ROLE_FILTER || ROLE_FILTER.includes(label);
  const runAnonymous = wanted('anonymous');
  const runAccounts = accounts.filter((a) => wanted(a.label));
  if (runAccounts.length && !PASSWORD) {
    console.error('CRAWL_PASSWORD is required to sign in the demo accounts (see seed-demo-roles.ts). Use CRAWL_ROLES=anonymous to skip.');
    process.exit(2);
  }
  console.log(`Routes: ${routes.length} (${routes.filter((r) => r.workspace).length} workspace). Accounts: ${runAccounts.map((a) => a.label).join(', ') || 'none'}.`);

  const browser = await chromium.launch({ headless: true, executablePath: chromePath() });
  const crawls = [];
  try {
    if (runAnonymous) crawls.push(await crawlAccount(browser, routes, null));
    const queue = [...runAccounts];
    const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const account = queue.shift();
        crawls.push(await crawlAccount(browser, routes, account));
      }
    });
    await Promise.all(workers);
  } finally {
    await browser.close();
  }

  const linkReport = await verifyLinks(discoverRoutes({ filtered: false }), crawls);
  const summary = crawls.map((c) => {
    const visited = c.results.filter((r) => !r.skipped);
    const failed = visited.filter((r) => r.issues.length);
    const outcomes = {};
    for (const r of visited) {
      const key = r.outcome.startsWith('redirect:') ? 'redirect' : r.outcome;
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    }
    return {
      label: c.label,
      landing: c.landing,
      signInError: c.signInError,
      visited: visited.length,
      passed: visited.length - failed.length,
      failed: failed.length,
      skipped: c.results.filter((r) => r.skipped).length,
      outcomes,
      expiredSession: c.expiredSession ? `${c.expiredSession.finalPath}${c.expiredSession.reason ? `?reason=${c.expiredSession.reason}` : ''}` : null,
    };
  });

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const reportPath = path.join(OUT_DIR, 'route-crawl.json');
  fs.writeFileSync(reportPath, JSON.stringify({ base: BASE, at: new Date().toISOString(), summary, links: linkReport, crawls }, null, 2));

  console.log('\n── Summary ──');
  console.table(summary.map(({ outcomes, ...s }) => ({ ...s, outcomes: JSON.stringify(outcomes) })));
  console.log(`Internal links checked: ${linkReport.checked}, broken: ${linkReport.broken.length}`);
  for (const b of linkReport.broken) console.log(`  BROKEN ${b.link} (${b.status}) from ${b.sources.join(' | ')}`);
  for (const c of crawls) for (const r of c.results) if (r.issues?.length) console.log(`  FAIL [${c.label}] ${r.url}: ${r.issues.join(' || ').slice(0, 300)}`);
  const expiredFailures = crawls.filter((c) => c.expiredSession && (c.expiredSession.finalPath !== '/login' || c.expiredSession.reason !== 'session-expired'));
  for (const c of expiredFailures) console.log(`  FAIL [${c.label}] expired session ended on ${c.expiredSession.finalPath} reason=${c.expiredSession.reason}`);
  console.log(`Report: ${reportPath}`);
  const anyFail = summary.some((s) => s.failed || s.signInError) || linkReport.broken.length || expiredFailures.length;
  process.exit(anyFail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
