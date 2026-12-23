#!/usr/bin/env node
/**
 * Reaches every page the way a person does: by clicking.
 *
 * route-crawl.mjs opens pages by address, so it cannot notice a page that no menu, tab, row or
 * link leads to. This script signs in once per demo account, then only clicks: the workspace menu
 * (the drawer on a phone), the header, the account menu, notices, tabs, table rows, links and
 * buttons that open or go back to something. It never submits a form and never presses a control
 * that changes data on purpose; opening a notice does mark it as read.
 *
 * For each account and width it reports:
 *   - pages the account may open (lib/workspace-access.ts, the menu's own rules) that no click reached;
 *   - links that end on a missing, refused or broken page, and in-page links without a target;
 *   - pages with no way back: no menu, or a record page without a control that returns to its list.
 *
 * Usage (from apps/web, with the API and a web server running on the demo seed):
 *   CRAWL_PASSWORD=<demo password> node scripts/click-reach.mjs
 *
 * Environment: CRAWL_BASE_URL, CRAWL_PASSWORD, CHROME_PATH and PLAYWRIGHT_CORE_PATH as in route-crawl.mjs;
 *   REACH_ROLES   comma list of labels, "anonymous" for a visitor (default: all)
 *   REACH_WIDTHS  default "1280,390"
 *   REACH_CONCURRENCY  accounts at a time (default 3)
 *   REACH_OUT     report directory (default <tmp>/uc-click-reach)
 *
 * Exit code 1 when anything above is found.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { BASE, api, launch, newSession, settle, signIn } from './lib/browser.mjs';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED_FILE = path.resolve(WEB_DIR, '../../platform/api/prisma/scripts/seed-demo-roles.ts');
const OUT_DIR = process.env.REACH_OUT ?? path.join(os.tmpdir(), 'uc-click-reach');
const WIDTHS = (process.env.REACH_WIDTHS ?? '1280,390').split(',').map(Number).filter(Boolean);
const ROLES = process.env.REACH_ROLES?.split(',').map((s) => s.trim()).filter(Boolean);
const CONCURRENCY = Math.max(1, Number(process.env.REACH_CONCURRENCY ?? 3));

/** Pages that open from an email or from another site, never from a menu. */
const FROM_OUTSIDE = new Set(['/auth/callback', '/verify-email', '/reset-password', '/join-organization', '/travel-plan/link']);

/** The lists that hold the records of a record page that not every account has. */
const LISTS = {
  '/pilgrims/[id]': ['/pilgrims'],
  '/groups/[id]': ['/groups'],
  '/bookings/[id]': ['/bookings'],
  '/compliance/[id]': ['/compliance/visas'],
  '/hotels/[id]': ['/hotels'],
  '/transport/vehicles/[id]': ['/transport/vehicles'],
  '/transport/drivers/[id]': ['/transport/drivers'],
  '/transport/routes/[id]': ['/transport/routes'],
  '/finance/invoices/[id]': ['/finance/invoices'],
  '/requests/[id]': ['/marketplace/requests/mine', '/marketplace/requests/open'],
  '/visa-requests/[id]': ['/visa-requests'],
  '/social/groups/[id]': ['/groups/mine'],
};
async function holdsRecords(page, session, url) {
  const { status, body } = await api(page, session, 'GET', url);
  if (status === 403) return false;
  if (status !== 200) throw new Error(`${url} answered ${status}, so it is unknown whether the account has records`);
  const list = Array.isArray(body?.data) ? body.data : body?.data?.items ?? body?.items ?? body?.data;
  return Array.isArray(list) ? list.length > 0 : true;
}

/** Pages whose rule lets an account in although its workspace has no use for them, so no menu offers them. */
const NOT_OFFERED = {
  // The organization's own details: its administrators, and travelers who want to register one.
  '/onboarding': (s) => !s.permissions.includes('core:tenant:update') && s.tenantSlug !== 'umrah-connect-travelers',
  '/social/groups': (s) => s.tenantType === 'PLATFORM',
  '/social/groups/[id]': (s) => s.tenantType === 'PLATFORM',
  // Every workspace has its own start page; this one belongs to agencies' operators.
  '/dashboard': (s) => s.home !== '/dashboard',
};

// ─── What exists and who may open it ──────────────────────────────────────────
function pagePatterns() {
  const found = [];
  const walk = (dir, segments, workspace) => {
    const file = path.join(dir, 'page.tsx');
    // A page that only forwards to another one is reached by its address in a menu and never stays on screen.
    if (fs.existsSync(file) && !/^\s*redirect\(/m.test(fs.readFileSync(file, 'utf8'))) found.push({ pattern: `/${segments.join('/')}`, workspace });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const group = /^\(.*\)$/.test(entry.name);
      walk(path.join(dir, entry.name), group ? segments : [...segments, entry.name], workspace || entry.name === '(dashboard)');
    }
  };
  walk(path.join(WEB_DIR, 'app'), [], false);
  return found;
}
const PAGES = pagePatterns();
const MATCHERS = [...PAGES]
  .sort((a, b) => a.pattern.split('[').length - b.pattern.split('[').length)
  .map((p) => ({ ...p, re: new RegExp(`^${p.pattern.replace(/\[[^/]+\]/g, '[^/]+')}/?$`) }));
const pageOf = (pathname) => MATCHERS.find((m) => m.re.test(pathname));

/** The app's own access rules, loaded from their source so that this script cannot drift from them. */
function loadAccessRules() {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const load = (file) => {
    const source = fs.readFileSync(path.join(WEB_DIR, 'lib', `${file}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const module = { exports: {} };
    new Function('module', 'exports', 'require', outputText)(module, module.exports, (name) => load(name.replace('./', '')));
    return module.exports;
  };
  return load('workspace-access');
}
const { canOpenRoute } = loadAccessRules();

function demoAccounts() {
  const source = fs.readFileSync(SEED_FILE, 'utf8');
  const rows = [...source.matchAll(/\{\s*email:\s*'([^']+)',\s*org:\s*([^,]+),\s*role:\s*'([A-Z_]+)'/g)]
    .map(([, email, org, role]) => ({ email, org: org.trim().replace(/'/g, ''), role }));
  return rows.map((r) => ({ ...r, label: rows.filter((o) => o.role === r.role).length > 1 ? `${r.role}@${r.org}` : r.role }));
}

// ─── Reading a page ───────────────────────────────────────────────────────────
/** Everything on screen that leads somewhere, numbered so that it can be clicked. */
function collectControls() {
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }) && !el.closest('[aria-hidden="true"], [inert]');
  };
  const LEADS = /^(back|go back|view|open|see|show|check|continue|return)\b/i;
  document.querySelectorAll('[data-reach]').forEach((el) => el.removeAttribute('data-reach'));
  const found = [];
  const add = (el, kind, href = null) => {
    if (!visible(el) || el.closest('.skip-link')) return;
    const layer = el.closest('[role="dialog"], [role="menu"]');
    const region = layer ? 'layer' : el.closest('aside') ? 'menu' : el.closest('#workspace-main') ? 'main' : el.closest('header, footer') ? 'frame' : 'main';
    el.setAttribute('data-reach', String(found.length));
    found.push({ n: found.length, kind, region, href, label: (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60) });
  };
  for (const el of document.querySelectorAll('a[href]')) if (!el.hasAttribute('download')) add(el, 'link', el.getAttribute('href'));
  for (const el of document.querySelectorAll('[role="tab"], details:not([open]) > summary')) add(el, 'tab');
  for (const el of document.querySelectorAll('tr.cursor-pointer')) add(el, 'row');
  for (const el of document.querySelectorAll('button')) {
    const name = (el.getAttribute('aria-label') || el.innerText || '').trim();
    if (el.getAttribute('role') !== 'tab' && !el.disabled && LEADS.test(name) && !/navigation|password|menu/i.test(name)) add(el, 'button');
  }
  return found;
}

function readState() {
  const main = document.querySelector('#workspace-main') ?? document.querySelector('main') ?? document.body;
  const body = document.body.innerText;
  const problem = document.querySelector('[data-access="denied"]') ? 'refused'
    : /We couldn’t find that page/.test(body) ? 'page not found'
      : /This page could not load/.test(body) ? 'page failed to load'
        : main.innerText.trim().length < 20 ? 'blank page' : '';
  const gone = main.innerText.match(/[^\n]*(not found|no longer available|unavailable|could not be loaded|couldn’t load)[^\n]*/i)?.[0] ?? '';
  const target = location.hash ? decodeURIComponent(location.hash.slice(1)) : '';
  return { url: location.pathname + location.search + location.hash, pathname: location.pathname, problem, gone: gone.slice(0, 120), missingAnchor: target && !document.getElementById(target) ? target : '' };
}

/** One key for links of the same kind: record ids do not count, the query's names do. */
function targetKey(href) {
  const url = new URL(href, BASE);
  const page = pageOf(url.pathname);
  const query = [...url.searchParams].map(([k, v]) => (v.length > 20 ? k : `${k}=${v}`)).join('&');
  return `${page?.pattern ?? url.pathname}${query ? `?${query}` : ''}${url.hash}`;
}

// ─── One person at one width ──────────────────────────────────────────────────
async function explore(browser, account, width) {
  const phone = width < 1024;
  const session = await newSession(browser, { viewport: { width, height: phone ? 844 : 900 }, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
  const page = await session.context.newPage();
  const report = { account: account.label, width, clicks: 0, reached: {}, unreached: [], noRecord: [], dead: [], noWayBack: [], unclickable: [], external: [], unsure: [] };
  const clicked = new Set();
  const queue = [];
  let publicRead = false;
  const signedIn = account.label !== 'anonymous';

  const read = () => page.evaluate(readState);
  const controls = () => page.evaluate(collectControls);
  const quiet = () => settle(page, 6_000);

  if (signedIn) await signIn(page, account.email);
  else { await page.goto(BASE, { waitUntil: 'domcontentloaded' }); await quiet(); }
  const home = (await read()).pathname;

  /** Opens the layer a control lives in: the phone drawer, the account menu or the notices. */
  const LAYERS = {
    drawer: () => page.getByRole('button', { name: /open (workspace )?navigation/i }).first(),
    account: () => page.getByRole('button', { name: /account menu/i }).first(),
    notices: () => page.getByRole('button', { name: /notification/i }).first(),
  };
  const openLayer = async (name) => {
    const trigger = LAYERS[name]();
    if (!(await trigger.isVisible().catch(() => false))) return false;
    await trigger.click({ timeout: 8_000 });
    await quiet();
    return true;
  };
  const closeLayer = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };
  const sameControl = (a) => (c) => c.kind === a.kind && c.region === a.region && (a.href ? targetKey(c.href) === a.key : c.label === a.label || a.kind === 'row');

  /** Presses a control found earlier, first opening the layer and tab it was found in. */
  const press = async (action) => {
    if (action.layer && !(await openLayer(action.layer))) return 'its menu is not on this page';
    if (action.tab) {
      const tab = (await controls()).find((c) => c.kind === 'tab' && c.label === action.tab);
      if (!tab) return 'its tab is not on this page';
      await page.locator(`[data-reach="${tab.n}"]`).click({ timeout: 8_000 });
      await quiet();
    }
    const control = (await controls()).find(sameControl(action));
    if (!control) return 'it is no longer on the page';
    const popup = session.context.waitForEvent('page', { timeout: 1_500 }).catch(() => null);
    const before = page.url();
    try {
      await page.locator(`[data-reach="${control.n}"]`).click({ timeout: 8_000 });
    } catch (e) {
      return `it cannot be clicked: ${String(e.message).match(/intercepts pointer events|not visible|outside of the viewport|Timeout/)?.[0] ?? 'error'}`;
    }
    report.clicks += 1;
    for (let i = 0; i < 40 && page.url() === before; i += 1) await page.waitForTimeout(50);
    await quiet();
    const extra = page.url() === before ? await popup : null;
    if (extra) {
      await extra.waitForLoadState('domcontentloaded').catch(() => {});
      await settle(extra, 6_000).catch(() => {});
      const state = await extra.evaluate(readState).catch(() => null);
      await extra.close().catch(() => {});
      return { state };
    }
    return { state: await read() };
  };

  /** Returns to a page by repeating the clicks that led to it. */
  const walk = async (route) => {
    await page.goto(BASE + home, { waitUntil: 'domcontentloaded' });
    await quiet();
    for (const action of route) {
      const result = await press(action);
      if (typeof result === 'string') return false;
      // "Add a hotel" opens the list with its form on top: close the form, as a person would, to use the page.
      if (await page.locator('[role="dialog"]').count()) await closeLayer();
    }
    return true;
  };

  const arrive = (state, action, route, from) => {
    const where = pageOf(state.pathname);
    const how = `${from}: ${action.layer ? `${action.layer} › ` : ''}${action.tab ? `tab ${action.tab} › ` : ''}${action.label || action.kind}`;
    if (!where || state.problem) report.dead.push({ from, control: how, href: action.href, landed: state.url, why: state.problem || 'no such page' });
    else if (state.missingAnchor) report.dead.push({ from, control: how, href: action.href, landed: state.url, why: `nothing on the page is named #${state.missingAnchor}` });
    else {
      if (state.gone) report.unsure.push({ control: how, landed: state.url, text: state.gone });
      if (!report.reached[where.pattern]) {
        report.reached[where.pattern] = how;
        // The public site is followed by the visitor; for somebody signed in only the first such page (Help) is read.
        if (!signedIn || where.workspace || !publicRead) queue.push({ pattern: where.pattern, route: [...route, action] });
        if (!where.workspace) publicRead = true;
      }
    }
  };

  const survey = async (item) => {
    if (!(await walk(item.route))) { report.unclickable.push({ page: item.pattern, control: report.reached[item.pattern], why: 'the clicks that led here did not work a second time' }); return; }
    const here = (await read()).url;
    const pathHere = here.split(/[?#]/)[0];
    const views = [{}];
    for (const tab of (await controls()).filter((c) => c.kind === 'tab')) views.push({ tab: tab.label });
    if (signedIn) views.push({ layer: 'account' }, { layer: 'notices' });
    if (phone) views.push({ layer: 'drawer' });
    let menuWorks = false;
    let returns = false;
    for (const view of views) {
      if (view.layer && !(await openLayer(view.layer))) continue;
      if (view.tab) {
        const tab = (await controls()).find((c) => c.kind === 'tab' && c.label === view.tab);
        if (!tab) continue;
        await page.locator(`[data-reach="${tab.n}"]`).click({ timeout: 8_000 }).catch(() => report.unclickable.push({ page: item.pattern, control: `tab ${view.tab}`, why: 'covered or off screen' }));
        await quiet();
      }
      const list = (await controls()).filter((c) => c.kind !== 'tab' && (view.layer ? c.region === 'layer' : c.region !== 'layer'));
      if (view.layer) await closeLayer();
      if (list.some((c) => c.href && (c.region === 'menu' || view.layer === 'drawer' || (!signedIn && new URL(c.href, BASE).pathname === '/')))) menuWorks = true;
      if (signedIn && !pageOf(pathHere)?.workspace && list.some((c) => c.href && pageOf(new URL(c.href, BASE).pathname)?.workspace)) menuWorks = true;
      const parent = item.pattern.replace(/\/\[[^/]+\]$/, '');
      const todo = [];
      for (const c of list) {
        let key = `${c.kind}:${c.label}`;
        if (c.href) {
          if (/^(mailto|tel):/.test(c.href)) continue;
          const url = new URL(c.href, BASE + pathHere);
          if (url.origin !== new URL(BASE).origin) { if (!report.external.includes(c.href)) report.external.push(c.href); continue; }
          if (url.pathname.startsWith('/proxy-api')) continue;
          c.href = url.pathname + url.search + url.hash;
          key = targetKey(c.href);
        } else if (c.kind === 'row') key = 'row';
        const isReturn = item.pattern !== parent && c.region === 'main' && (/\bback\b/i.test(c.label) || (c.href && pageOf(c.href.split(/[?#]/)[0])?.pattern === parent));
        if (isReturn) returns = true;
        if (signedIn && !pageOf(pathHere)?.workspace && !pageOf(new URL(c.href ?? '/', BASE).pathname)?.workspace) continue;
        const scope = c.region === 'main' ? item.pattern : c.region === 'layer' ? view.layer : signedIn ? c.region : 'frame';
        const id = `${scope}|${key}`;
        if (clicked.has(id)) continue;
        clicked.add(id);
        todo.push({ ...c, key, ...view });
      }
      for (const action of todo) {
        let result = await press(action);
        if (typeof result === 'string') {
          // The page may have moved on since it was read: go back to it and try once more.
          if (await walk(item.route)) result = await press(action);
        }
        if (typeof result === 'string') report.unclickable.push({ page: item.pattern, control: action.label, href: action.href, why: result });
        else if (result.state) arrive(result.state, action, item.route, item.pattern);
        if (page.url() !== BASE + here) {
          await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
          await quiet();
          if (page.url() !== BASE + here) await walk(item.route);
        } else await closeLayer();
      }
      if (view.tab && todo.length) await walk(item.route);
    }
    const workspace = pageOf(pathHere)?.workspace;
    if (!menuWorks) report.noWayBack.push({ page: item.pattern, why: !signedIn ? 'no link to the home page' : workspace ? 'no menu on the page' : 'a public page without a link to the workspace', url: here });
    if (workspace && /\[[^/]+\]$/.test(item.pattern) && !returns) report.noWayBack.push({ page: item.pattern, why: 'no control returns to the list', url: here });
  };

  report.reached[pageOf(home).pattern] = signedIn ? 'after signing in' : 'the home page';
  queue.push({ pattern: pageOf(home).pattern, route: [] });
  while (queue.length) {
    const item = queue.shift();
    try {
      await survey(item);
    } catch (e) {
      report.unclickable.push({ page: item.pattern, control: 'the page', why: `the check stopped: ${String(e.message).split('\n')[0]}` });
    }
  }

  let allowed;
  if (signedIn) {
    // A long run outlives the access token: loading the page renews it before the questions below.
    await walk([]);
    const { body } = await api(page, session, 'GET', '/auth/me');
    const me = body.data;
    const tenant = me.tenant ?? {};
    const subject = { permissions: me.permissions, tenantType: me.tenantType ?? tenant.type, tenantSlug: me.tenantSlug ?? tenant.slug, tenantStatus: me.tenantStatus ?? tenant.status };
    report.subject = { ...subject, home };
    allowed = PAGES.filter((p) => p.workspace && canOpenRoute(subject, p.pattern.replace(/\[[^/]+\]/g, 'x')));
  } else allowed = PAGES.filter((p) => !p.workspace);
  report.allowed = allowed.length;
  for (const { pattern } of allowed) {
    if (report.reached[pattern] || FROM_OUTSIDE.has(pattern)) continue;
    if (signedIn && NOT_OFFERED[pattern]?.(report.subject)) continue;
    // A record page cannot be reached when this account has no such record; the API says whether that is so.
    if (signedIn && LISTS[pattern] && (await Promise.all(LISTS[pattern].map((url) => holdsRecords(page, session, url)))).every((has) => !has)) report.noRecord.push(pattern);
    else report.unreached.push(pattern);
  }
  await session.context.close();
  return report;
}

// ─── Run ──────────────────────────────────────────────────────────────────────
const people = [{ label: 'anonymous' }, ...demoAccounts()].filter((a) => !ROLES || ROLES.includes(a.label));
// The agency's accounts see the most pages: they start first, so that the run does not end waiting for them.
const weight = (a) => (/^OPERATOR/.test(a.label) ? 0 : 1);
const jobs = WIDTHS.flatMap((width) => people.map((account) => ({ account, width }))).sort((a, b) => weight(a.account) - weight(b.account));
fs.mkdirSync(OUT_DIR, { recursive: true });
const browser = await launch();
const reports = [];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (jobs.length) {
    const { account, width } = jobs.shift();
    const report = await explore(browser, account, width).catch((e) => ({ account: account.label, width, failed: String(e.message).split('\n')[0] }));
    reports.push(report);
    fs.writeFileSync(path.join(OUT_DIR, `${account.label.replace(/\W+/g, '_')}-${width}.json`), JSON.stringify(report, null, 2));
    if (report.failed) { console.log(`FAIL ${account.label} at ${width}: ${report.failed}`); continue; }
    const bad = report.unreached.length + report.dead.length + report.noWayBack.length + report.unclickable.length;
    console.log(`${bad ? 'FAIL' : 'PASS'} ${account.label} at ${width}: ${Object.keys(report.reached).length} pages reached with ${report.clicks} clicks`);
    for (const p of report.unreached) console.log(`  not reachable: ${p}`);
    for (const p of report.noRecord) console.log(`  not run, the account has no such record: ${p}`);
    for (const d of report.dead) console.log(`  dead: ${d.control} → ${d.landed} (${d.why})`);
    for (const w of report.noWayBack) console.log(`  no way back: ${w.page} (${w.why})`);
    for (const u of report.unclickable) console.log(`  not clickable or not checked: ${u.page}: ${u.control} (${u.why})`);
    for (const u of report.unsure) console.log(`  look at: ${u.control} → ${u.landed} "${u.text}"`);
  }
}));
await browser.close();
const failed = reports.some((r) => r.failed || r.unreached.length || r.dead.length || r.noWayBack.length || r.unclickable.length);
process.exit(failed ? 1 : 0);
