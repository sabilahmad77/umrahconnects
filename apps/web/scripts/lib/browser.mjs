/**
 * What every browser script here shares: launching Chrome, recording checks, signing in,
 * calling the API as the person in the page, and reading the log mail driver's output.
 * Settings come from the environment; see journeys.mjs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

export const BASE = (process.env.CRAWL_BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '');
export const PASSWORD = process.env.CRAWL_PASSWORD ?? '';
export const API_LOG = process.env.API_LOG ?? '';
const OUT = process.env.JOURNEY_OUT ?? path.join(os.tmpdir(), 'uc-journeys');

// ─── Harness ──────────────────────────────────────────────────────────────────
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [process.env.PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean);
  const npx = path.join(os.homedir(), '.npm/_npx');
  if (fs.existsSync(npx)) for (const e of fs.readdirSync(npx)) candidates.push(path.join(npx, e, 'node_modules/playwright-core'));
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* next */
    }
  }
  throw new Error('playwright-core not found');
}

const results = [];
export const cspViolations = [];
let section = '';
/** Names the group that the next checks belong to. */
export const setSection = (name) => { section = name; };
export function check(name, ok, evidence = '', kind = 'real') {
  results.push({ section, name, ok: !!ok, kind, evidence: String(evidence).slice(0, 600) });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${section}]${kind === 'real' ? '' : ` (${kind})`} ${name}${evidence ? ` — ${String(evidence).slice(0, 300)}` : ''}`);
}
export function note(name, evidence = '') {
  results.push({ section, name, ok: null, kind: 'note', evidence: String(evidence).slice(0, 600) });
  console.log(`NOTE [${section}] ${name}${evidence ? ` — ${String(evidence).slice(0, 400)}` : ''}`);
}
export async function guarded(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(`${name}: journey aborted`, false, String(e?.message ?? e).split('\n')[0]);
  }
}
export async function shot(page, name) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false }).catch(() => {});
}

const apiInFlight = new WeakMap();

/** A browser context whose every page records the API traffic and the bearer token in use. */
export async function newSession(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
  const session = { context, bearer: null, traffic: [] };
  const inFlight = new Set();
  apiInFlight.set(context, inFlight);
  const isApi = (r) => r.url().includes('/proxy-api/');
  context.on('request', (r) => { if (isApi(r)) inFlight.add(r); });
  const finished = (r) => inFlight.delete(r);
  // A tab that closed, or that got another document, never reports how its earlier requests ended.
  const forget = (p) => { for (const r of inFlight) if (r.frame().page() === p) inFlight.delete(r); };
  context.on('page', (p) => p.on('close', () => forget(p)));
  context.on('response', (r) => {
    if (r.request().isNavigationRequest() && r.status() < 300 && r.frame() === r.frame().page().mainFrame()) forget(r.frame().page());
  });
  context.on('requestfinished', finished);
  context.on('requestfailed', finished);
  context.on('request', (r) => {
    const auth = r.headers().authorization;
    if (auth && r.url().includes('/proxy-api/')) session.bearer = auth;
  });
  context.on('console', (m) => {
    if (/Content[- ]Security[- ]Policy/i.test(m.text())) cspViolations.push(`[${section}] ${m.text().slice(0, 300)}`);
  });
  context.on('response', (r) => {
    const u = r.url();
    if (u.includes('/proxy-api/')) session.traffic.push({ method: r.request().method(), url: u.slice(u.indexOf('/proxy-api') + 10), status: r.status(), at: Date.now() });
  });
  return session;
}
export const calls = (session, method, re) => session.traffic.filter((t) => t.method === method && re.test(t.url));

export async function settle(page, ms = 12_000) {
  await page.waitForLoadState('networkidle', { timeout: ms }).catch(() => {});
  // Playwright's networkidle fires once per document, so after a click it says nothing about the
  // request that click sent. Wait for the API traffic itself to go quiet.
  const context = page.context();
  const quietBy = Date.now() + 20_000;
  let quietSince = 0;
  while (Date.now() < quietBy) {
    if (apiInFlight.get(context).size > 0) quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
    else if (Date.now() - quietSince >= 500) break;
    await page.waitForTimeout(50);
  }
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const busy = await page.evaluate(() => /Checking your session…|Opening sign in…|Opening your workspace…/.test(document.body?.innerText ?? '')).catch(() => false);
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(200);
}

export async function signIn(page, email, password = PASSWORD, retries = 6) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.locator('form button[type="submit"]:not([disabled])').first().waitFor({ timeout: 60_000 });
  await page.fill('#signin-email', email);
  await page.fill('#signin-password', password);
  await page.locator('form button[type="submit"]').first().click();
  const deadline = Date.now() + 120_000;
  let chose = false;
  while (Date.now() < deadline) {
    if (!new URL(page.url()).pathname.startsWith('/login')) break;
    if (!chose && (await page.locator('#signin-workspace').count())) {
      const value = await page.locator('#signin-workspace option:not([value=""])').first().getAttribute('value');
      await page.selectOption('#signin-workspace', value);
      await page.locator('form button[type="submit"]').first().click();
      chose = true;
    }
    const alert = await page.locator('[role="alert"]').first().textContent({ timeout: 100 }).catch(() => null);
    if (alert && /too many/i.test(alert) && retries > 0) {
      note(`sign-in of ${email} rate limited; waiting a minute`, alert);
      await page.waitForTimeout(60_000);
      return signIn(page, email, password, retries - 1);
    }
    if (alert && /fail|incorrect|invalid|locked/i.test(alert)) throw new Error(`sign-in of ${email} refused: ${alert.trim()}`);
    await page.waitForTimeout(300);
  }
  if (new URL(page.url()).pathname.startsWith('/login')) throw new Error(`sign-in of ${email} did not leave /login`);
  await settle(page);
  return new URL(page.url()).pathname;
}

/** Calls the API as the session in the page, returning { status, body }. */
export async function api(page, session, method, url, body) {
  return page.evaluate(
    async ({ method: m, url: u, body: b, authorization }) => {
      const r = await fetch(`/proxy-api${u}`, {
        method: m,
        credentials: 'include',
        headers: { ...(authorization ? { Authorization: authorization } : {}), ...(b ? { 'Content-Type': 'application/json' } : {}) },
        body: b ? JSON.stringify(b) : undefined,
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { method, url, body, authorization: session.bearer },
  );
}
export const open = async (page, url) => {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await settle(page);
};

/** axe on what is on screen now: states and dialogs a route crawl never reaches. */
let axeSource = null;
function loadAxe() {
  if (axeSource) return axeSource;
  const store = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../node_modules/.pnpm');
  const entry = fs.readdirSync(store).find((e) => e.startsWith('axe-core@'));
  axeSource = fs.readFileSync(path.join(store, entry, 'node_modules/axe-core/axe.min.js'), 'utf8');
  return axeSource;
}
export async function axeState(page, label, scope) {
  await page.evaluate(loadAxe());
  const violations = await page.evaluate(async (root) => {
    const result = await window.axe.run(root ?? document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] });
    return result.violations.map((v) => `${v.id}×${v.nodes.length} (${v.nodes[0]?.target?.join(' ')?.slice(0, 80)})`);
  }, scope ?? null);
  check(`axe: ${label}`, !violations.length, violations.join('; '));
}
export const DIALOG = '[role="dialog"], [role="alertdialog"]';
/** A dialog that is open now: focus inside, named, and clean under axe. */
export async function dialogState(page, label) {
  const state = await page.evaluate((selector) => {
    const d = document.querySelector(selector);
    if (!d) return { open: false };
    const labelledby = d.getAttribute('aria-labelledby');
    return { open: true, focusInside: d.contains(document.activeElement), named: !!(d.getAttribute('aria-label') || (labelledby && document.getElementById(labelledby)?.textContent?.trim())) };
  }, DIALOG);
  check(`dialog: ${label} takes focus and has a name`, state.open && state.focusInside && state.named, JSON.stringify(state));
  await axeState(page, `${label} dialog`, DIALOG);
}

export const path_ = (page) => new URL(page.url()).pathname;
export const text = (page) => page.evaluate(() => document.body.innerText);
export const hasText = async (page, re, timeout = 15_000) => {
  try {
    await page.getByText(re).first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
};

// ─── Mail written by the log driver ───────────────────────────────────────────
export const logSize = () => (API_LOG && fs.existsSync(API_LOG) ? fs.statSync(API_LOG).size : 0);
export function logSince(offset) {
  if (!API_LOG || !fs.existsSync(API_LOG)) return '';
  const fd = fs.openSync(API_LOG, 'r');
  const size = fs.statSync(API_LOG).size;
  const buf = Buffer.alloc(Math.max(0, size - offset));
  fs.readSync(fd, buf, 0, buf.length, offset);
  fs.closeSync(fd);
  return buf.toString('utf8');
}
export const mailsTo = (log, to) => (log.match(new RegExp(`\\[dev-mail\\] to=${to.replace(/[.+]/g, '\\$&')}[^\\n]*`, 'g')) ?? []);

/**
 * The first link matching `pattern` in the newest mail to `to` written since `offset`, as a path on this
 * site; null when none arrives. Reads only that person's mail, so scripts can run side by side.
 */
export async function mailedLink(offset, to, pattern, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const mails = logSince(offset).split('[dev-mail] ').filter((m) => m.startsWith(`to=${to} `));
    const link = mails.at(-1)?.match(/https?:\/\/[^\s"'<>]+/g)?.find((u) => pattern.test(u));
    if (link) {
      const url = new URL(link);
      return url.pathname + url.search;
    }
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
  return null;
}

/** Chrome from CHROME_PATH, or the one installed on a Mac. */
export function launch() {
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return loadPlaywright().chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || (fs.existsSync(mac) ? mac : undefined) });
}

/** Runs the groups named on the command line (default: all), writes the report and ends the process. */
export async function runSections(name, sections) {
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((w) => !(w in sections));
  if (unknown.length) {
    console.error(`Unknown group: ${unknown.join(', ')}. Available: ${Object.keys(sections).join(', ')}`);
    process.exit(2);
  }
  if (!PASSWORD) {
    console.error('CRAWL_PASSWORD is required.');
    process.exit(2);
  }
  const browser = await launch();
  try {
    for (const [key, run] of Object.entries(sections)) {
      if (wanted.length && !wanted.includes(key)) continue;
      setSection(key);
      await guarded(key, () => run(browser));
    }
  } finally {
    await browser.close();
  }
  setSection('csp');
  check('no CSP violation in any journey', !cspViolations.length, cspViolations.slice(0, 5).join(' || '));
  fs.mkdirSync(OUT, { recursive: true });
  const report = path.join(OUT, `${name}.json`);
  fs.writeFileSync(report, JSON.stringify(results, null, 2));
  const scored = results.filter((r) => r.ok !== null);
  const failed = scored.filter((r) => !r.ok);
  console.log(`\n${scored.length - failed.length}/${scored.length} checks passed (${scored.filter((r) => r.kind === 'simulated').length} simulated). Report: ${report}`);
  for (const f of failed) console.log(`  FAIL [${f.section}] ${f.name} — ${f.evidence}`);
  process.exit(failed.length ? 1 : 0);
}
