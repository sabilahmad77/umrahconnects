#!/usr/bin/env node
/**
 * Real-browser journeys against a running web + API (sandbox payments, local
 * storage, logged mail). They read and write the database they run against, so
 * they create records (invoices, documents, a throwaway account) but never reset
 * anything. Point them at a development stack only.
 *
 * Usage (from apps/web, production build on 3100, API running):
 *
 *   CRAWL_PASSWORD=<demo password> node scripts/journeys.mjs [session payments csp documents email roles forms keyboard golden]
 *
 * Environment:
 *   CRAWL_BASE_URL   web origin (default http://localhost:3100)
 *   CRAWL_PASSWORD   password of the seeded demo accounts
 *   API_LOG          the API's log file, to confirm what the log mail driver sent
 *   STORAGE_DIR      the API's local storage root, for the missing-object check (default: skipped)
 *   JOURNEY_OUT      directory for the JSON report and screenshots
 *   CHROME_PATH / PLAYWRIGHT_CORE_PATH   as in route-crawl.mjs
 *
 * What a check calls "simulated" was forced with request interception because the
 * local stand-ins cannot produce it. Everything else is the real API. Exit code 1 on any failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const BASE = (process.env.CRAWL_BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '');
const PASSWORD = process.env.CRAWL_PASSWORD ?? '';
const API_LOG = process.env.API_LOG ?? '';
const STORAGE_DIR = process.env.STORAGE_DIR ?? '';
const OUT = process.env.JOURNEY_OUT ?? path.join(os.tmpdir(), 'uc-journeys');
const SECTIONS = process.argv.slice(2);
const RUN = (name) => !SECTIONS.length || SECTIONS.includes(name);

const ADMIN = 'admin@alharamain.sa';
const FINANCE = 'finance@alharamain.sa';
const STAFF = 'staff@alharamain.sa';
const HOTEL = 'hotel@makkahgrand.dev';
const TRANSPORT = 'transport@haramaintransport.dev';
const VISA = 'visa.officer@alharamain.sa';
const VISA_AGENCY = 'visa@fastvisa.dev';
const TRAVELER = 'traveler@umrahconnect.dev';
const SUPER = 'superadmin@umrahconnect.dev';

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
const cspViolations = [];
let section = '';
function check(name, ok, evidence = '', kind = 'real') {
  results.push({ section, name, ok: !!ok, kind, evidence: String(evidence).slice(0, 600) });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${section}]${kind === 'real' ? '' : ` (${kind})`} ${name}${evidence ? ` — ${String(evidence).slice(0, 300)}` : ''}`);
}
function note(name, evidence = '') {
  results.push({ section, name, ok: null, kind: 'note', evidence: String(evidence).slice(0, 600) });
  console.log(`NOTE [${section}] ${name}${evidence ? ` — ${String(evidence).slice(0, 400)}` : ''}`);
}
async function guarded(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(`${name}: journey aborted`, false, String(e?.message ?? e).split('\n')[0]);
  }
}
async function shot(page, name) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false }).catch(() => {});
}

const apiInFlight = new WeakMap();

/** A browser context whose every page records the API traffic and the bearer token in use. */
async function newSession(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
  const session = { context, bearer: null, traffic: [] };
  apiInFlight.set(context, 0);
  const isApi = (r) => r.url().includes('/proxy-api/');
  context.on('request', (r) => { if (isApi(r)) apiInFlight.set(context, apiInFlight.get(context) + 1); });
  const finished = (r) => { if (isApi(r)) apiInFlight.set(context, apiInFlight.get(context) - 1); };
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
const calls = (session, method, re) => session.traffic.filter((t) => t.method === method && re.test(t.url));

async function settle(page, ms = 12_000) {
  await page.waitForLoadState('networkidle', { timeout: ms }).catch(() => {});
  // Playwright's networkidle fires once per document, so after a click it says nothing about the
  // request that click sent. Wait for the API traffic itself to go quiet.
  const context = page.context();
  const quietBy = Date.now() + 20_000;
  let quietSince = 0;
  while (Date.now() < quietBy) {
    if (apiInFlight.get(context) > 0) quietSince = 0;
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

async function signIn(page, email, password = PASSWORD, retries = 6) {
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
async function api(page, session, method, url, body) {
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
const open = async (page, url) => {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await settle(page);
};

/** axe on what is on screen now: states and dialogs a route crawl never reaches. */
let axeSource = null;
function loadAxe() {
  if (axeSource) return axeSource;
  const store = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../node_modules/.pnpm');
  const entry = fs.readdirSync(store).find((e) => e.startsWith('axe-core@'));
  axeSource = fs.readFileSync(path.join(store, entry, 'node_modules/axe-core/axe.min.js'), 'utf8');
  return axeSource;
}
async function axeState(page, label, scope) {
  await page.evaluate(loadAxe());
  const violations = await page.evaluate(async (root) => {
    const result = await window.axe.run(root ?? document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] });
    return result.violations.map((v) => `${v.id}×${v.nodes.length} (${v.nodes[0]?.target?.join(' ')?.slice(0, 80)})`);
  }, scope ?? null);
  check(`axe: ${label}`, !violations.length, violations.join('; '));
}
const DIALOG = '[role="dialog"], [role="alertdialog"]';
/** A dialog that is open now: focus inside, named, and clean under axe. */
async function dialogState(page, label) {
  const state = await page.evaluate((selector) => {
    const d = document.querySelector(selector);
    if (!d) return { open: false };
    const labelledby = d.getAttribute('aria-labelledby');
    return { open: true, focusInside: d.contains(document.activeElement), named: !!(d.getAttribute('aria-label') || (labelledby && document.getElementById(labelledby)?.textContent?.trim())) };
  }, DIALOG);
  check(`dialog: ${label} takes focus and has a name`, state.open && state.focusInside && state.named, JSON.stringify(state));
  await axeState(page, `${label} dialog`, DIALOG);
}

const path_ = (page) => new URL(page.url()).pathname;
const text = (page) => page.evaluate(() => document.body.innerText);
const hasText = async (page, re, timeout = 15_000) => {
  try {
    await page.getByText(re).first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
};

// ─── Session ──────────────────────────────────────────────────────────────────
const storedTokens = (page) =>
  page.evaluate(() => ({
    cookie: /(?:^|; )accessToken=/.test(document.cookie),
    local: !!localStorage.getItem('accessToken'),
    session: !!sessionStorage.getItem('accessToken'),
    legacyRefresh: !!localStorage.getItem('refreshToken'),
  }));
const signedInOn = async (page, want) => path_(page) === want && !/Sign in to Umrah Connect/.test(await text(page));

async function sessionJourney(browser) {
  section = 'session';
  await guarded('reload', async () => {
    const s = await newSession(browser);
    const page = await s.context.newPage();
    const landing = await signIn(page, ADMIN);
    const stores = await storedTokens(page);
    check('token not in a JS-readable cookie or localStorage after sign-in', !stores.cookie && !stores.local && !stores.legacyRefresh, JSON.stringify(stores));
    check('sessionStorage holds the tab token', stores.session, JSON.stringify(stores));
    const cookies = await s.context.cookies();
    check('refresh cookie is httpOnly', cookies.some((c) => /uc_rt$/.test(c.name) && c.httpOnly), cookies.map((c) => `${c.name}:${c.httpOnly ? 'httpOnly' : 'js'}`).join(','));
    const before = calls(s, 'POST', /auth\/refresh/).length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await settle(page);
    check('reload keeps the session and the page', await signedInOn(page, landing), path_(page));
    const refreshed = calls(s, 'POST', /auth\/refresh/).slice(before);
    note('refresh calls for one reload', `${refreshed.length} ${refreshed.map((r) => r.status).join(',')}`);
    check('every API call after reload succeeded (no 401 surfaced)', !s.traffic.slice(-10).some((t) => t.status === 401), s.traffic.slice(-10).map((t) => `${t.status} ${t.url.slice(0, 30)}`).join(' | '));

    // Reload again while anything from the previous load may still be in flight.
    for (let round = 0; round < 3; round += 1) {
      await page.reload({ waitUntil: 'commit' }).catch(() => {});
      await page.waitForTimeout(40 + round * 60);
      await page.reload({ waitUntil: 'commit' }).catch(() => {});
      await page.waitForTimeout(40);
    }
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await settle(page);
    const rapid = calls(s, 'POST', /auth\/refresh/).map((r) => r.status);
    check('rapid repeated reloads keep the session', await signedInOn(page, landing), `path ${path_(page)}; refresh statuses seen: ${rapid.join(',') || 'none'}`);
    if (path_(page) === landing) {
      await page.waitForTimeout(32_000);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await settle(page);
      check('session still alive 32s after rapid reloads (past the API reuse-detection grace)', await signedInOn(page, landing), `path ${path_(page)}; refresh statuses: ${calls(s, 'POST', /auth\/refresh/).map((r) => r.status).join(',')}`);
    }
    await s.context.close();
  });

  const concurrentTabs = async (label, disableLocks) => {
    const s = await newSession(browser);
    if (disableLocks) await s.context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined }));
    const first = await s.context.newPage();
    const landing = await signIn(first, ADMIN);
    const tabs = [first];
    for (let i = 0; i < 4; i += 1) tabs.push(await s.context.newPage());
    // New tabs have no token of their own, so all four restore through the same cookie at once.
    await Promise.all(tabs.slice(1).map((t) => t.goto(`${BASE}${landing}`, { waitUntil: 'domcontentloaded', timeout: 90_000 })));
    await Promise.all(tabs.map((t) => settle(t)));
    const paths = tabs.map(path_);
    const refresh = calls(s, 'POST', /auth\/refresh/).map((r) => r.status);
    check(`${label}: 5 tabs opened at once all stay signed in`, paths.every((p) => p === landing), `paths ${paths.join(',')}; refresh ${refresh.join(',')}`);
    // Every tab's token rejected at the same moment, so every tab refreshes at once.
    s.traffic.length = 0;
    await Promise.all(
      tabs.map(async (t) => {
        await t.route('**/proxy-api/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false,"error":{"code":"UNAUTHORIZED","message":"expired"}}' }), { times: 1 });
      }),
    );
    await Promise.all(tabs.map((t) => t.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 })));
    await Promise.all(tabs.map((t) => settle(t)));
    const refresh2 = calls(s, 'POST', /auth\/refresh/).map((r) => r.status);
    const paths2 = tabs.map(path_);
    check(`${label}: 5 tabs refreshing at once all stay signed in (simulated 401)`, paths2.every((p) => p === landing), `paths ${paths2.join(',')}; refresh ${refresh2.join(',')}`, 'simulated');
    // The session must really still be alive server-side, from the cookie the browser now holds.
    const probe = await s.context.newPage();
    await probe.goto(`${BASE}${landing}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await settle(probe);
    check(`${label}: a further new tab restores from the surviving cookie`, await signedInOn(probe, landing), `${path_(probe)}; cookie present: ${(await s.context.cookies()).some((c) => /uc_rt$/.test(c.name))}`);
    await s.context.close();
  };
  await guarded('concurrent tabs', () => concurrentTabs('with Web Locks', false));
  await guarded('concurrent tabs without locks', () => concurrentTabs('without Web Locks (fallback path)', true));

  await guarded('logout', async () => {
    const s = await newSession(browser);
    const a = await s.context.newPage();
    const landing = await signIn(a, ADMIN);
    const b = await s.context.newPage();
    await b.goto(`${BASE}${landing}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await settle(b);
    check('second tab is signed in', path_(b) === landing, path_(b));
    await a.getByRole('button', { name: 'Sign out' }).first().click();
    const out = await hasText(a, /Sign in to Umrah Connect/, 30_000);
    check('sign-out lands on the sign-in page', out && path_(a) === '/login', path_(a));
    await b.waitForURL((u) => u.pathname === '/login', { timeout: 20_000 }).catch(() => {});
    check('the other tab follows the sign-out at once', path_(b) === '/login', b.url().replace(BASE, ''));
    const stores = await storedTokens(b);
    check('no token left in any store of the other tab', !stores.cookie && !stores.local && !stores.session, JSON.stringify(stores));
    const after = await api(a, { bearer: null }, 'POST', '/auth/refresh', {});
    check('refresh is refused after sign-out', after.status === 401, after.status);
    await open(a, landing);
    check('workspace page after sign-out redirects to sign-in', path_(a) === '/login', a.url().replace(BASE, ''));
    await s.context.close();
  });

  await guarded('expiry', async () => {
    const s = await newSession(browser);
    const page = await s.context.newPage();
    const landing = await signIn(page, STAFF);
    // Refresh token gone (expired or revoked server-side) and the access token rejected.
    await s.context.clearCookies();
    await page.route('**/proxy-api/**', async (route, request) => {
      if (/auth\/refresh|auth\/logout/.test(request.url())) return route.continue();
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false,"error":{"code":"UNAUTHORIZED","message":"expired"}}' });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForURL((u) => u.pathname === '/login', { timeout: 30_000 }).catch(() => {});
    const url = new URL(page.url());
    check('expired session reaches sign-in with the notice and the return path', url.pathname === '/login' && url.searchParams.get('reason') === 'session-expired' && url.searchParams.get('returnTo') === landing, url.pathname + url.search);
    check('the notice is shown', await hasText(page, /Your session has ended/));
    await axeState(page, 'sign-in with the session notice');
    const stores = await storedTokens(page);
    check('expiry leaves no token behind', !stores.cookie && !stores.local && !stores.session, JSON.stringify(stores));
    await page.unroute('**/proxy-api/**');
    await page.fill('#signin-email', STAFF);
    await page.fill('#signin-password', PASSWORD);
    await page.locator('form button[type="submit"]').first().click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 }).catch(() => {});
    check('signing in again resumes the page', path_(page) === landing, path_(page));
    await s.context.close();
  });

  await guarded('revocation', async () => {
    // Signed out everywhere from one browser: another browser's session ends on its next request.
    const one = await newSession(browser);
    const a = await one.context.newPage();
    const landing = await signIn(a, STAFF);
    const two = await newSession(browser);
    const b = await two.context.newPage();
    await signIn(b, STAFF);
    const revoked = await api(a, one, 'POST', '/auth/logout-all', {});
    check('logout-all accepted', revoked.status === 200 || revoked.status === 201, revoked.status);
    await b.reload({ waitUntil: 'domcontentloaded' });
    await b.waitForURL((u) => u.pathname === '/login', { timeout: 30_000 }).catch(() => {});
    check('the other browser reaches sign-in', path_(b) === '/login', b.url().replace(BASE, ''));
    void landing;
    await one.context.close();
    await two.context.close();
  });

  await guarded('transient', async () => {
    const s = await newSession(browser);
    const page = await s.context.newPage();
    const landing = await signIn(page, STAFF);
    const down = async (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"success":false,"error":{"code":"UNAVAILABLE","message":"down"}}' });
    await page.route('**/proxy-api/**', down);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForURL((u) => u.pathname === '/login', { timeout: 30_000 }).catch(() => {});
    const url = new URL(page.url());
    check('an unreachable API does not claim the session ended', url.searchParams.get('reason') === 'session-unconfirmed', url.pathname + url.search, 'simulated');
    await shot(page, 'session-unconfirmed');
    await page.unroute('**/proxy-api/**', down);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await settle(page);
    check('reloading once the API is back resumes the session', path_(page) !== '/login', `${path_(page)} (landing ${landing})`, 'simulated');
    await s.context.close();
  });
}

// ─── Payments ─────────────────────────────────────────────────────────────────
async function newInvoiceFromUi(page, session, { name, subtotal }) {
  await open(page, '/finance');
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('label', { hasText: 'Customer name' }).locator('input').fill(name);
  await dialog.locator('label', { hasText: 'Subtotal' }).locator('input').fill(String(subtotal));
  await dialog.locator('label', { hasText: 'Tax' }).locator('input').fill('0');
  await dialog.getByRole('button', { name: /Create|Save/ }).last().click();
  await page.waitForURL(/\/finance\/invoices\/[^/]+$/, { timeout: 30_000 });
  await settle(page);
  return path_(page).split('/').pop();
}
async function paymentsTab(page) {
  await page.getByRole('tab', { name: 'Payments', exact: false }).first().click();
  await page.waitForTimeout(150);
}
const invoiceState = async (page, session, id) => (await api(page, session, 'GET', `/finance/invoices/${id}`)).body?.data;

async function paymentsJourney(browser) {
  section = 'payments';
  const s = await newSession(browser);
  const page = await s.context.newPage();
  await signIn(page, FINANCE);
  let invoiceId = null;

  await guarded('invoice', async () => {
    const before = calls(s, 'POST', /finance\/invoices$/).length;
    invoiceId = await newInvoiceFromUi(page, s, { name: `Journey Payer ${Date.now()}`, subtotal: 1000 });
    check('draft invoice created through the form', !!invoiceId && calls(s, 'POST', /finance\/invoices$/).length === before + 1, invoiceId);
    await paymentsTab(page);
    check('a draft cannot take a card payment', await hasText(page, /Issue the invoice before collecting a payment/));
    await page.getByRole('button', { name: /^Issue/ }).first().click();
    const confirm = page.getByRole('dialog');
    if (await confirm.count()) await confirm.getByRole('button', { name: /Issue/ }).last().click();
    await settle(page);
    await paymentsTab(page);
    await hasText(page, /Amount to charge/, 20_000);
    const inv = await invoiceState(page, s, invoiceId);
    check('issued state comes from the server', ['SENT', 'ISSUED'].includes(inv?.status), inv?.status);
  });
  if (!invoiceId) return s.context.close();
  const invoicePath = `/finance/invoices/${invoiceId}`;

  await guarded('amount validation', async () => {
    const amount = page.locator('#card-amount');
    await amount.fill('99999');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    check('amount above the balance is refused before any request', await hasText(page, /more than|exceed|Up to|at most/i, 3_000) && !calls(s, 'POST', /payments\/intents$/).length);
    await amount.fill('abc');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    const invalid = await amount.getAttribute('aria-invalid');
    check('garbage amount marks the field invalid', invalid === 'true', invalid);
  });

  await guarded('provider outage', async () => {
    const down = (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'PAYMENT_PROVIDER_UNAVAILABLE', message: 'The payment provider is unavailable. Try again shortly.' } }) });
    await page.route('**/proxy-api/payments/intents', down);
    await page.locator('#card-amount').fill('100');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    const said = await hasText(page, /The payment could not continue/);
    const message = await hasText(page, /payment provider is unavailable/i, 3_000);
    check('an outage shows the failure, not success', said && message && !(await hasText(page, /Payment confirmed/, 500)), '', 'simulated');
    await shot(page, 'payment-outage');
    await axeState(page, 'payment provider outage');
    await page.unroute('**/proxy-api/payments/intents', down);
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.locator('#card-amount').fill('100');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    check('recovery after the outage reaches the payment form', await hasText(page, /Simulate a declined card/, 20_000), '', 'simulated');
    await axeState(page, 'sandbox payment form');
  });

  await guarded('declined then recovered', async () => {
    const amountLabel = await page.getByRole('button', { name: /Complete test payment of/ }).textContent();
    await page.getByRole('button', { name: 'Simulate a declined card' }).click();
    check('declined shows Payment not completed', await hasText(page, /Payment not completed/, 20_000), amountLabel);
    await axeState(page, 'declined payment');
    let inv = await invoiceState(page, s, invoiceId);
    check('declined attempt moved no money', Number(inv.paidCents) === 0, `paidCents ${inv.paidCents}`);
    const pays = inv.payments.map((p) => `${p.status}:${p.failureReason ?? ''}`).join(',');
    check('server recorded the failed attempt', /FAILED/.test(pays), pays);
    await page.getByRole('button', { name: 'Try again' }).click();
    await settle(page);
    await page.locator('#card-amount').fill('100');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    await hasText(page, /Complete test payment of/, 20_000);
    // Success must wait for the server: hold the answer and watch the screen.
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/proxy-api/payments/intents/*/confirm', async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole('button', { name: /Complete test payment of/ }).click();
    await page.waitForTimeout(1_500);
    const early = await page.getByText('Payment confirmed').count();
    const stillPaid = (await invoiceState(page, s, invoiceId)).paidCents;
    check('no success shown while the server has not answered', early === 0 && Number(stillPaid) === 0, `success elements ${early}, paidCents ${stillPaid}`);
    release();
    check('success shown once the server answered', await hasText(page, /Payment confirmed/, 20_000));
    await page.unroute('**/proxy-api/payments/intents/*/confirm');
    inv = await invoiceState(page, s, invoiceId);
    check('server state proves the payment', Number(inv.paidCents) === 10_000 && inv.payments.some((p) => p.status === 'COMPLETED'), `paid ${inv.paidCents} status ${inv.status}`);
    await shot(page, 'payment-confirmed');
    check('invoice shows partial payment', ['PARTIALLY_PAID', 'PARTIAL'].includes(inv.status) || Number(inv.paidCents) < Number(inv.totalCents), inv.status);
  });

  await guarded('pending attempt', async () => {
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.locator('#card-amount').fill('50');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    await hasText(page, /Complete test payment of/, 20_000);
    const inv = await invoiceState(page, s, invoiceId);
    const open_ = inv.payments.filter((p) => ['PENDING', 'PROCESSING'].includes(p.status));
    check('an open attempt is PENDING on the server and pays nothing', open_.length === 1 && Number(inv.paidCents) === 10_000, open_.map((p) => p.status).join());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await settle(page);
    if (!new URL(page.url()).search.includes('payment=')) await paymentsTab(page);
    const resumed = await hasText(page, /Complete test payment of|Open card attempts/, 15_000);
    check('reload resumes the attempt instead of losing it', resumed, new URL(page.url()).search);
    const cancel = page.getByRole('button', { name: 'Cancel attempt' });
    await open(page, invoicePath);
    await paymentsTab(page);
    if (await cancel.count()) {
      await cancel.first().click();
      await page.getByRole('dialog').waitFor();
      await dialogState(page, 'confirm cancel attempt');
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel attempt' }).click();
      await hasText(page, /Payment attempt cancelled/, 15_000);
      const after = await invoiceState(page, s, invoiceId);
      check('cancelling the attempt closes it on the server', !after.payments.some((p) => ['PENDING', 'PROCESSING'].includes(p.status)), after.payments.map((p) => p.status).join());
    } else note('no open-attempt row to cancel', await text(page).then((t) => t.slice(0, 200)));
  });

  await guarded('delayed webhook', async () => {
    // The sandbox settles synchronously, so "the provider has not answered yet" is forced.
    const inv = await invoiceState(page, s, invoiceId);
    const paid = inv.payments.find((p) => p.status === 'COMPLETED');
    let phase = 'processing';
    const rewrite = async (route) => {
      try {
        const response = await route.fetch();
        const body = await response.json();
        if (phase === 'processing' && body?.data) { body.data.status = 'PROCESSING'; body.data.gateway = 'stripe'; body.data.gatewayStatus = 'processing'; }
        await route.fulfill({ response, json: body });
      } catch {
        /* the page moved on while this was in flight */
      }
    };
    await page.route(`**/proxy-api/payments/${paid.id}`, rewrite);
    await open(page, `${invoicePath}?payment=${paid.id}`);
    const processing = await hasText(page, /Payment processing|Confirming the payment|Still confirming/, 20_000);
    check('a delayed provider answer shows a waiting state, never success', processing && (await page.getByText('Payment confirmed').count()) === 0, new URL(page.url()).search, 'simulated');
    await shot(page, 'payment-processing');
    await axeState(page, 'payment processing');
    phase = 'done';
    const again = page.getByRole('button', { name: 'Check again' });
    if (await again.count()) {
      await again.first().click();
      check('"Check again" re-reads the server and shows the real outcome', await hasText(page, /Payment confirmed|Payment refunded/, 20_000), '', 'simulated');
    } else {
      check('polling picks up the real outcome', await hasText(page, /Payment confirmed|Payment refunded/, 30_000), '', 'simulated');
    }
    await page.unroute(`**/proxy-api/payments/${paid.id}`, rewrite);
    await open(page, invoicePath);
  });

  await guarded('refunds', async () => {
    await open(page, invoicePath);
    await paymentsTab(page);
    const refundButton = page.getByRole('button', { name: /^Refund payment of/ }).first();
    await refundButton.click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialogState(page, 'refund');
    await dialog.locator('label', { hasText: 'Amount' }).locator('input').fill('20');
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Journey partial refund');
    const before = (await invoiceState(page, s, invoiceId)).payments.find((p) => p.status === 'COMPLETED');
    const posted = () => s.traffic.filter((t) => /\/refund(\?|$)/.test(t.url));
    // Same synchronous double click a person produces, plus a third press while busy.
    await dialog.getByRole('button', { name: 'Refund', exact: true }).dblclick();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
    await settle(page);
    let refunds = posted();
    const afterPartial = (await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id);
    check('double click sent one refund request', refunds.length === 1, refunds.map((r) => r.status).join());
    check('double click refunded once (20.00)', Number(afterPartial.refundedCents) === 2_000 && afterPartial.status === 'PARTIALLY_REFUNDED', `refunded ${afterPartial.refundedCents} ${afterPartial.status}`);
    const tx = await api(page, s, 'GET', `/payments/${before.id}/transactions`);
    // REFUND_ATTEMPT only records that the request was sent; the money moves in REFUNDED.
    const refundRows = (tx.body?.data ?? []).filter((t) => /REFUND/i.test(String(t.type ?? t.kind ?? '')) && (t.type ?? t.kind) !== 'REFUND_ATTEMPT');
    note('refund transactions recorded', JSON.stringify((tx.body?.data ?? []).map((t) => [t.type ?? t.kind, t.amountCents, t.status])).slice(0, 300));
    if (refundRows.length) check('one refund transaction', refundRows.length === 1, refundRows.length);

    // The person repeats the same refund at once: nothing new may happen, and the screen must say so.
    await page.getByRole('button', { name: /^Refund payment of/ }).first().click();
    await dialog.waitFor();
    await dialog.locator('label', { hasText: 'Amount' }).locator('input').fill('20');
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Journey partial refund');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    const repeatSaid = await page.locator('[data-sonner-toast]').filter({ hasText: /No second refund was made/ }).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => {});
    const afterRepeat = (await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id);
    check('repeating the same refund inside the window refunds nothing more', Number(afterRepeat.refundedCents) === 2_000, `refunded ${afterRepeat.refundedCents}`);
    check('and the screen says no second refund was made', repeatSaid);

    // The same refund submitted again in the attempt window, past the in-tab guard (retry, second tab).
    const replayBody = { amount: 20, reason: 'Journey partial refund' };
    const replayed = await page.evaluate(async ({ id, body, authorization, key }) => {
      const send = () => fetch(`/proxy-api/payments/${id}/refund`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', Authorization: authorization, 'Idempotency-Key': key }, body: JSON.stringify(body) }).then((r) => r.status);
      return Promise.all([send(), send()]);
    }, { id: before.id, body: { ...replayBody, reason: 'Journey concurrent replay' }, authorization: s.bearer, key: `journey-${Date.now()}` });
    const afterReplay = (await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id);
    check('two concurrent API requests with one key refund at most once', Number(afterReplay.refundedCents) <= 4_000, `statuses ${replayed}; refunded ${afterReplay.refundedCents}`);
    note('replay outcome', `statuses ${replayed}; refunded ${afterReplay.refundedCents}`);

    // The refund happens but its answer is lost, and the person retries after the attempt window.
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.getByRole('button', { name: /^Refund payment of/ }).first().click();
    await dialog.waitFor();
    const beforeLost = Number((await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id).refundedCents);
    const refundUrl = `**/proxy-api/payments/${before.id}/refund*`;
    const lostAnswer = async (route) => { await route.fetch(); await route.abort('connectionfailed'); };
    await page.route(refundUrl, lostAnswer);
    await dialog.locator('label', { hasText: 'Amount' }).locator('input').fill('5');
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Journey lost answer');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    check('a lost answer says the outcome is unknown, not that nothing changed', await hasText(page, /Refund not confirmed/, 15_000), '', 'simulated');
    await page.unroute(refundUrl, lostAnswer);
    const afterLost = Number((await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id).refundedCents);
    check('the server did make that refund', afterLost === beforeLost + 500, `${beforeLost} -> ${afterLost}`, 'simulated');
    await page.waitForTimeout(31_000);
    // Closing the dialog and coming back must not turn the retry into a second refund.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.getByRole('button', { name: /^Refund payment of/ }).first().click();
    await dialog.waitFor();
    check('reopening resumes the unanswered refund with its fields locked', (await hasText(page, /Refund not confirmed/, 15_000)) && await dialog.locator('label', { hasText: 'Amount' }).locator('input').isDisabled(), '', 'simulated');
    await dialog.getByRole('button', { name: 'Try again', exact: true }).click();
    const lostSaid = await page.locator('[data-sonner-toast]').filter({ hasText: /No second refund was made/ }).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
    const afterRetry = Number((await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id).refundedCents);
    check('retrying after the attempt window refunds nothing more', afterRetry === afterLost, `${afterLost} -> ${afterRetry}`, 'simulated');
    check('and the screen says no second refund was made after the retry', lostSaid, '', 'simulated');

    // A failed refund stays open and says nothing changed.
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.getByRole('button', { name: /^Refund payment of/ }).first().click();
    await dialog.waitFor();
    const failure = (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'BAD_REQUEST', message: 'The provider refused the refund.' } }) });
    await page.route(`**/proxy-api/payments/${before.id}/refund*`, failure);
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Journey failing refund');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    check('a refused refund is reported in the dialog', await hasText(page, /Refund not completed/, 15_000), '', 'simulated');
    await axeState(page, 'refund error', DIALOG);
    await page.unroute(`**/proxy-api/payments/${before.id}/refund*`, failure);

    // Reason too short, amount too large: refused before any request.
    const beforeCount = posted().length;
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('x');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    check('short reason refused locally', (await hasText(page, /at least 3 characters/, 3_000)) && posted().length === beforeCount);
    await dialog.locator('label', { hasText: 'Amount' }).locator('input').fill('100000');
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Too much');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await page.waitForTimeout(400);
    check('amount above the refundable balance refused locally', posted().length === beforeCount, await dialog.getByRole('alert').textContent().catch(() => ''));

    // Full refund of what is left.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.getByRole('button', { name: /^Refund payment of/ }).first().click();
    await dialog.waitFor();
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Journey full refund');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
    await settle(page);
    const full = (await invoiceState(page, s, invoiceId)).payments.find((p) => p.id === before.id);
    check('full refund leaves the payment REFUNDED on the server', full.status === 'REFUNDED' && Number(full.refundedCents) === Number(full.amountCents), `${full.status} ${full.refundedCents}/${full.amountCents}`);
    check('no further refund is offered', (await page.getByRole('button', { name: /^Refund payment of/ }).count()) === 0);
    await shot(page, 'payment-refunded');
    refunds = posted();
    note('all refund requests', refunds.map((r) => r.status).join());
  });

  await guarded('manual payment', async () => {
    await open(page, invoicePath);
    await paymentsTab(page);
    const record = page.getByRole('button', { name: 'Record payment' });
    if (!(await record.count())) return note('no manual payment form on this invoice');
    const form = page.locator('form', { has: record });
    const number = form.locator('input').first();
    const beforeInv = await invoiceState(page, s, invoiceId);
    await number.fill('10');
    const refs = form.locator('input[placeholder*="TXN"]');
    if (await refs.count()) await refs.fill(`JOURNEY-${Date.now()}`);
    const before = calls(s, 'POST', /finance\/invoices\/[^/]+\/payments$/).length;
    await record.dblclick();
    await settle(page);
    const count = calls(s, 'POST', /finance\/invoices\/[^/]+\/payments$/).length - before;
    const afterInv = await invoiceState(page, s, invoiceId);
    check('double click records one manual payment', count === 1 && Number(afterInv.paidCents) === Number(beforeInv.paidCents) + 1_000, `requests ${count}; paid ${beforeInv.paidCents}→${afterInv.paidCents}`);
  });

  await guarded('permissions', async () => {
    const other = await newSession(browser);
    const p = await other.context.newPage();
    await signIn(p, TRAVELER);
    const read = await api(p, other, 'GET', `/finance/invoices/${invoiceId}`);
    check('a traveler cannot read the invoice', [403, 404].includes(read.status), read.status);
    await open(p, invoicePath);
    check('a traveler opening the invoice page gets a heading and no record', !!(await p.locator('h1').count()) && !/Journey Payer/.test(await text(p)), (await p.locator('h1').first().textContent().catch(() => '')) ?? '');
    await other.context.close();
  });
  await s.context.close();

  // Traveler checkout on a marketplace booking.
  await guarded('traveler checkout', async () => {
    const t = await newSession(browser);
    const p = await t.context.newPage();
    await signIn(p, TRAVELER);
    // A booking of its own, so this runs on any database and does not wait for a seeded one.
    const listings = await api(p, t, 'GET', '/marketplace/listings?limit=20');
    const items = listings.body?.data?.items ?? listings.body?.data ?? [];
    const listing = (Array.isArray(items) ? items : []).find((l) => Number(l.priceCents ?? l.basePriceCents ?? 0) > 0) ?? (Array.isArray(items) ? items[0] : null);
    if (listing) {
      const start = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
      const made = await api(p, t, 'POST', `/marketplace/listings/${listing.id}/bookings`, { customerName: 'Journey Traveler', startDate: start, partySize: 1 });
      note('traveler booking for checkout', `${made.status} ${String(made.body?.data?.id ?? JSON.stringify(made.body)).slice(0, 120)}`);
    }
    await open(p, '/my-bookings');
    const pay = p.getByRole('button', { name: /^Pay/ }).first();
    if (!(await pay.count())) {
      note('traveler has no payable booking in this database', (await text(p)).slice(0, 200));
      await t.context.close();
      return;
    }
    await pay.click();
    const ready = await hasText(p, /Complete test payment of|Payment confirmed|Payment not completed/, 30_000);
    check('checkout opens the sandbox panel', ready, new URL(p.url()).search);
    await p.getByRole('button', { name: 'Simulate a declined card' }).click();
    check('declined card reported', await hasText(p, /Payment not completed/, 20_000));
    await p.getByRole('button', { name: 'Try again' }).click();
    await hasText(p, /Complete test payment of/, 20_000);
    const attempt = new URL(p.url()).searchParams.get('checkout');
    await p.reload({ waitUntil: 'domcontentloaded' });
    await settle(p);
    check('reload keeps the attempt in the address bar', new URL(p.url()).searchParams.get('checkout') === attempt, attempt);
    await hasText(p, /Complete test payment of/, 20_000);
    await p.getByRole('button', { name: /Complete test payment of/ }).click();
    check('confirmed only after the server answered', await hasText(p, /Payment confirmed/, 30_000));
    const view = await api(p, t, 'GET', `/payments/checkout/${attempt}`);
    check('server shows the attempt paid', ['COMPLETED', 'SUCCEEDED'].includes(view.body?.data?.status), view.body?.data?.status);
    await t.context.close();
  });
}

// ─── CSP against the real Stripe.js ────────────────────────────────────────────
async function cspJourney(browser) {
  section = 'csp';
  const s = await newSession(browser);
  const page = await s.context.newPage();
  await signIn(page, FINANCE);
  await guarded('stripe', async () => {
    // The local API has no Stripe account, so its answers are forced; Stripe.js, its frames and
    // its API calls (refused, with this placeholder key) are the real ones the policy has to allow.
    const invoiceId = await newInvoiceFromUi(page, s, { name: `Journey CSP ${Date.now()}`, subtotal: 50 });
    await page.getByRole('button', { name: /^Issue/ }).first().click();
    await settle(page);
    await page.route('**/proxy-api/payments/providers', (route) => route.fulfill({ json: { success: true, data: { active: 'stripe', providers: [{ name: 'stripe', configured: true, sandbox: false, testMode: true, publishableKey: 'pk_test_51Placeholder00000000000000000000000000000000000000000000000000000000000000000000000000000000000' }] } } }));
    const fake = { id: '00000000-0000-4000-8000-00000000abcd', status: 'PENDING', amountCents: 5000, currency: 'SAR', gateway: 'stripe', gatewayStatus: 'requires_payment_method', clientSecret: 'pi_3PlaceholderPlaceholder_secret_PlaceholderPlaceholderPlaceholder00' };
    await page.route('**/proxy-api/payments/intents', (route) => route.fulfill({ json: { success: true, data: fake } }));
    const stripeHosts = new Set();
    page.on('request', (r) => {
      const host = new URL(r.url()).hostname;
      if (/stripe/.test(host)) stripeHosts.add(host);
    });
    await open(page, `/finance/invoices/${invoiceId}`);
    await paymentsTab(page);
    await page.locator('#card-amount').fill('50');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    await page.waitForTimeout(12_000);
    await shot(page, 'csp-stripe');
    const violations = cspViolations.filter((v) => v.startsWith('[csp]'));
    const frames = page.frames().map((f) => f.url()).filter((u) => /stripe/.test(u)).map((u) => new URL(u).origin);
    check('Stripe.js loaded under the policy', stripeHosts.has('js.stripe.com'), [...stripeHosts].join(','), 'simulated');
    check('Stripe frames were allowed', frames.length > 0, [...new Set(frames)].join(','), 'simulated');
    check('no CSP violation on the Stripe checkout', !violations.length, violations.slice(0, 5).join(' || '), 'simulated');
  });
  await s.context.close();
}

// ─── Documents ────────────────────────────────────────────────────────────────
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function documentsJourney(browser) {
  section = 'documents';
  const s = await newSession(browser);
  const page = await s.context.newPage();
  await signIn(page, VISA);
  const list = await api(page, s, 'GET', '/compliance/visas?limit=50');
  const visas = list.body?.data?.items ?? list.body?.data ?? [];
  const visa = (Array.isArray(visas) ? visas : []).find((v) => !['CANCELLED'].includes(v.status));
  if (!visa) {
    note('no visa application to attach documents to', JSON.stringify(list.body).slice(0, 200));
    await s.context.close();
    return;
  }
  await open(page, `/compliance/${visa.id}`);
  const tab = page.getByRole('tab', { name: /Documents/ });
  if (await tab.count()) await tab.first().click();
  const uniqueName = `Journey document ${Date.now()}`;
  const row = () => page.locator('li', { hasText: uniqueName });

  await guarded('empty and required', async () => {
    const nameField = page.getByLabel('Document name *');
    await nameField.waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Add document' }).click();
    check('required name refused with a field error', await hasText(page, /Enter the document name/, 5_000));
    check('the field is marked and described', (await nameField.getAttribute('aria-invalid')) === 'true', await nameField.getAttribute('aria-describedby'));
    await axeState(page, 'document form with a field error');
    await nameField.fill(uniqueName);
    await page.getByRole('button', { name: 'Add document' }).dblclick();
    await hasText(page, /Document added to the checklist/, 15_000);
    await settle(page);
    const added = await row().count();
    check('double click added one document', added === 1, added);
  });

  const input = () => row().locator('input[type="file"]');
  await guarded('validation', async () => {
    await input().setInputFiles({ name: 'notes.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
    check('wrong type refused before upload', await hasText(page, /Upload a PDF or an image/, 5_000));
    await input().setInputFiles({ name: 'huge.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(15 * 1024 * 1024 + 1) });
    check('too large refused before upload', await hasText(page, /larger than 15 MB/, 5_000));
    await input().setInputFiles({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('this is not a pdf at all') });
    const refused = await page.waitForResponse((r) => /\/documents\//.test(r.url()) && r.request().method() !== 'GET', { timeout: 30_000 }).catch(() => null);
    check('the server refuses bytes that are not the claimed type', refused && refused.status() >= 400, refused?.status());
    await settle(page);
    check('rejected upload leaves the document without a file', (await row().getByRole('button', { name: /Upload/ }).count()) === 1);
  });

  await guarded('failure and retry', async () => {
    const pattern = `**/proxy-api/**/documents/**`;
    const aborter = (route, request) => (request.method() === 'POST' || request.method() === 'PUT' ? route.abort('failed') : route.continue());
    await page.route(pattern, aborter);
    await input().setInputFiles({ name: 'passport.pdf', mimeType: 'application/pdf', buffer: PDF });
    await page.waitForTimeout(1_500);
    check('a dropped connection reports the failure', await hasText(page, /failed|could not|Network Error|reach/i, 15_000), '', 'simulated');
    await page.unroute(pattern, aborter);
    await settle(page);
    // Retry with the same file: the input was reset, so the same file can be chosen again.
    await input().setInputFiles({ name: 'passport.pdf', mimeType: 'application/pdf', buffer: PDF });
    const ok = await hasText(page, /Uploaded passport.pdf as version 1/, 30_000);
    check('retrying the same file succeeds', ok);
    await settle(page);
    await axeState(page, 'document list with a file');
    check('the document now offers Open and Replace', (await row().getByRole('button', { name: /^Open /, exact: false }).count()) >= 1 && (await row().getByRole('button', { name: /Replace/ }).count()) === 1);
  });

  await guarded('progress', async () => {
    let seen = false;
    const watcher = setInterval(async () => {
      if (await row().getByRole('status').count().catch(() => 0)) seen = true;
    }, 40);
    await input().setInputFiles({ name: 'passport-2.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([PDF, Buffer.alloc(4 * 1024 * 1024)]) });
    await hasText(page, /as version 2/, 60_000);
    clearInterval(watcher);
    check('upload progress announced while uploading', seen, '');
    await settle(page);
  });

  let docId = null;
  await guarded('download', async () => {
    const docs = await api(page, s, 'GET', `/compliance/visas/${visa.id}/documents`);
    const found = (docs.body?.data ?? []).find((d) => d.name === uniqueName);
    docId = found?.id;
    check('document record does not expose a storage path', !!found && !/^\/uploads\//.test(found.url ?? ''), String(found?.url ?? '').slice(0, 20));
    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 20_000 }),
      row().getByRole('button', { name: `Open ${uniqueName}` }).click(),
    ]);
    const response = await popup.waitForEvent('response', { timeout: 20_000 }).catch(() => null);
    const signed = await api(page, s, 'GET', `/documents/visa/${docId}/url`);
    const fileUrl = signed.body?.data?.url;
    check('a short-lived signed link is minted', !!fileUrl, String(fileUrl ?? '').replace(/([?&](sig|signature|token|expires)[^&]*)/gi, '').slice(0, 80));
    const fetched = await page.evaluate(async (u) => {
      const r = await fetch(u);
      const buf = new Uint8Array(await r.arrayBuffer());
      return { status: r.status, size: buf.length, head: String.fromCharCode(...buf.slice(0, 5)), disposition: r.headers.get('content-disposition') };
    }, fileUrl);
    check('the signed link returns the file that was uploaded', fetched.status === 200 && fetched.head === '%PDF-', JSON.stringify(fetched));
    void response;
    await popup.close().catch(() => {});
  });

  await guarded('permissions', async () => {
    const other = await newSession(browser);
    const p = await other.context.newPage();
    await signIn(p, HOTEL);
    const denied = await api(p, other, 'GET', `/documents/visa/${docId}/url`);
    check('another organization cannot mint a link to the file', [403, 404].includes(denied.status), denied.status);
    await open(p, `/compliance/${visa.id}`);
    check('another organization sees no record on the page', !(await text(p)).includes(uniqueName) && !!(await p.locator('h1').count()), await p.locator('h1').first().textContent().catch(() => ''));
    await other.context.close();
    const travel = await newSession(browser);
    const q = await travel.context.newPage();
    await signIn(q, TRAVELER);
    const deniedT = await api(q, travel, 'GET', `/documents/visa/${docId}/url`);
    check('an unrelated traveler cannot mint a link', [403, 404].includes(deniedT.status), deniedT.status);
    await travel.context.close();
  });

  await guarded('missing object', async () => {
    // The file itself gone from storage: only the file this journey uploaded is touched.
    let removed = 0;
    if (STORAGE_DIR && fs.existsSync(STORAGE_DIR)) {
      const docs = await api(page, s, 'GET', `/compliance/visas/${visa.id}/documents`);
      const stored = (docs.body?.data ?? []).find((d) => d.id === docId)?.url ?? '';
      const key = stored.startsWith('private:') ? stored.slice('private:'.length) : '';
      for (const candidate of [path.join(STORAGE_DIR, 'private', key), path.join(STORAGE_DIR, key)]) {
        if (key && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          fs.unlinkSync(candidate);
          removed += 1;
        }
      }
    }
    if (!removed) note('missing object: storage file not located, using a forced 404 for the signed URL request');
    const force = (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'This file is no longer available.' } }) });
    if (!removed) await page.route(`**/proxy-api/documents/visa/${docId}/url*`, force);
    const popupPromise = page.waitForEvent('popup', { timeout: 10_000 }).catch(() => null);
    await row().getByRole('button', { name: `Open ${uniqueName}` }).click();
    const popup = await popupPromise;
    await page.waitForTimeout(2_500);
    const toastShown = await page.locator('[data-sonner-toast]').filter({ hasText: /no longer|not found|could not open|unavailable|missing/i }).first().isVisible().catch(() => false);
    const popupStatus = popup ? await popup.evaluate(() => document.body?.innerText?.slice(0, 200) ?? '').catch(() => '(closed)') : '(no popup)';
    const rawError = /"success":\s*false/.test(popupStatus);
    check(removed ? 'a missing file is reported in the app, not as a raw error page in a new tab' : 'a refused link closes the placeholder tab and says why', !rawError && (toastShown || popupStatus === '(closed)'), `removed ${removed}; toast ${toastShown}; tab: ${popupStatus}`, removed ? 'real' : 'simulated');
    await shot(page, 'document-missing');
    if (popup) await shot(popup, 'document-missing-tab').catch(() => {});
    if (popup) await popup.close().catch(() => {});
    if (!removed) await page.unroute(`**/proxy-api/documents/visa/${docId}/url*`, force);
  });

  await guarded('delete', async () => {
    await open(page, `/compliance/${visa.id}`);
    if (await tab.count()) await tab.first().click();
    await row().getByRole('button', { name: `Remove ${uniqueName}` }).click();
    await page.getByRole('dialog').waitFor();
    await dialogState(page, 'confirm remove document');
    await page.getByRole('dialog').getByRole('button', { name: 'Remove document' }).click();
    check('delete confirms', await hasText(page, /Document removed/, 15_000));
    await settle(page);
    check('the row is gone', (await row().count()) === 0);
    const denied = await api(page, s, 'GET', `/documents/visa/${docId}/url`);
    check('the deleted document has no link any more', [403, 404].includes(denied.status), denied.status);
  });
  await s.context.close();
}

// ─── Email-triggering flows ───────────────────────────────────────────────────
const logSize = () => (API_LOG && fs.existsSync(API_LOG) ? fs.statSync(API_LOG).size : 0);
function logSince(offset) {
  if (!API_LOG || !fs.existsSync(API_LOG)) return '';
  const fd = fs.openSync(API_LOG, 'r');
  const size = fs.statSync(API_LOG).size;
  const buf = Buffer.alloc(Math.max(0, size - offset));
  fs.readSync(fd, buf, 0, buf.length, offset);
  fs.closeSync(fd);
  return buf.toString('utf8');
}
const mailsTo = (log, to) => (log.match(new RegExp(`\\[dev-mail\\] to=${to.replace(/[.+]/g, '\\$&')}[^\\n]*`, 'g')) ?? []);

async function emailJourney(browser) {
  section = 'email';
  const stamp = Date.now();
  const email = `journey+${stamp}@example.com`;
  const firstPassword = `Journey-${stamp}-Aa1!`;
  const newPassword = `Journey-${stamp}-Bb2!`;
  const s = await newSession(browser);
  const page = await s.context.newPage();
  let offset = logSize();
  let verifyLink = null;

  await guarded('register and verify email', async () => {
    await open(page, '/signup');
    // The traveler path of the signup page.
    const traveler = page.getByRole('button', { name: /traveler|pilgrim/i }).first();
    if (await traveler.count()) await traveler.click().catch(() => {});
    await page.locator('#signup-firstName').waitFor({ timeout: 20_000 });
    check('changing the signup step moves focus to its heading', await page.evaluate(() => document.activeElement?.tagName === 'H1'), await page.evaluate(() => document.activeElement?.tagName));
    await page.locator('form button[type="submit"]').first().click();
    check('empty signup shows field errors', await hasText(page, /First name is required/, 5_000));
    const invalid = await page.locator('form [aria-invalid="true"]').count();
    check('invalid fields are marked', invalid > 0, invalid);
    await axeState(page, 'signup with field errors');
    check('focus moved to the first invalid field', await page.evaluate(() => document.activeElement?.getAttribute('aria-invalid') === 'true'));
    await page.fill('#signup-firstName', 'Journey');
    await page.fill('#signup-lastName', 'Traveler');
    await page.fill('#signup-email', email);
    await page.fill('#signup-password', firstPassword);
    const accept = page.locator('form input[type="checkbox"]');
    for (let i = 0; i < (await accept.count()); i += 1) await accept.nth(i).check();
    await page.locator('form button[type="submit"]').first().dblclick();
    await page.waitForURL((u) => !u.pathname.startsWith('/signup'), { timeout: 60_000 }).catch(() => {});
    await settle(page);
    check('signup enters the workspace', !path_(page).startsWith('/signup'), path_(page));
    const registers = calls(s, 'POST', /auth\/register$/);
    check('double click registered once', registers.filter((r) => r.status < 300).length === 1, registers.map((r) => r.status).join());
    await page.waitForTimeout(1_000);
    const log = logSince(offset);
    const mails = mailsTo(log, email);
    if (API_LOG) check('exactly one verification mail logged', mails.length === 1, mails.join(' | ').slice(0, 200));
    verifyLink = log.match(/https?:\/\/[^\s"']*verify-email[^\s"']*/)?.[0] ?? null;
    check('banner tells the person to confirm', await hasText(page, /Confirm your email address/, 15_000));
    offset = logSize();
    const resend = page.getByRole('button', { name: 'Resend verification email' });
    if (await resend.count()) {
      const answered = page.waitForResponse((r) => /verify-email\/request/.test(r.url()), { timeout: 30_000 }).catch(() => null);
      await resend.dblclick();
      await answered;
      await page.waitForTimeout(1_500);
      const requests = calls(s, 'POST', /verify-email\/request/);
      check('double click on resend sends one request', requests.length === 1, requests.map((r) => r.status).join());
      check('resend button then waits', await resend.isDisabled().catch(() => false));
      note('resend outcome', `${requests.map((r) => r.status).join()} mails ${mailsTo(logSince(offset), email).length}`);
      await shot(page, 'email-resend');
    }
    if (verifyLink) {
      offset = logSize();
      const rel = verifyLink.replace(/^https?:\/\/[^/]+/, '');
      await open(page, rel);
      await page.getByRole('button', { name: 'Confirm email address' }).dblclick();
      check('the emailed link confirms the address', await hasText(page, /Email confirmed/, 20_000), path_(page));
      check('double click confirmed once, without a false "already used"', (await page.getByText(/already/i).count()) === 0 && calls(s, 'POST', /verify-email\/confirm/).length === 1, calls(s, 'POST', /verify-email\/confirm/).map((c) => c.status).join());
      await open(page, rel);
      await page.getByRole('button', { name: 'Confirm email address' }).click();
      check('opening the link twice says it was already used, not a bare error', await hasText(page, /Already confirmed|already used/, 20_000));
    } else if (API_LOG) check('verification link found in the mail log', false, 'no link');
  });

  await guarded('forgot password', async () => {
    const c = await newSession(browser);
    const p = await c.context.newPage();
    await open(p, '/login');
    await p.locator('form button[type="submit"]:not([disabled])').first().waitFor({ timeout: 60_000 });
    const forgot = p.getByRole('button', { name: 'Forgot password?' });
    await forgot.click();
    check('asking without an email says what is needed', await hasText(p, /Enter your account email address first/, 5_000));
    check('no request without an email', calls(c, 'POST', /forgot-password/).length === 0);
    const down = (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'MAIL_UNAVAILABLE', message: 'Email delivery is not configured on this service.' } }) });
    await p.fill('#signin-email', email);
    await p.route('**/proxy-api/auth/forgot-password', down);
    await forgot.click();
    check('delivery failure is said plainly, not as a confirmation', await hasText(p, /Email delivery is not configured/, 10_000), '', 'simulated');
    await p.unroute('**/proxy-api/auth/forgot-password', down);
    offset = logSize();
    c.traffic.length = 0;
    await forgot.dblclick();
    const confirmed = await hasText(p, /Password reset requested/, 30_000);
    check('confirmation shown (same wording for an unknown address)', confirmed && (await hasText(p, /If an account exists for that email/, 2_000)));
    await p.waitForTimeout(1_500);
    const requests = calls(c, 'POST', /forgot-password/);
    check('double click requests one reset', requests.length === 1, requests.map((r) => r.status).join());
    const log = logSince(offset);
    if (API_LOG) check('one reset mail logged', mailsTo(log, email).length === 1, mailsTo(log, email).join(' | ').slice(0, 160));
    const link = log.match(/https?:\/\/[^\s"']*reset-password[^\s"']*/)?.[0];
    await c.context.close();
    if (link) {
      const r = await newSession(browser);
      const q = await r.context.newPage();
      const rel = link.replace(/^https?:\/\/[^/]+/, '');
      await open(q, rel);
      const fields = q.locator('input[type="password"]');
      await q.locator('form button[type="submit"]').first().click();
      check('empty reset refused', (await q.locator('[aria-invalid="true"], [role="alert"]').count()) > 0 || (await hasText(q, /password/i, 3_000)));
      for (let i = 0; i < (await fields.count()); i += 1) await fields.nth(i).fill(newPassword);
      await q.locator('form button[type="submit"]').first().click();
      check('reset completes and asks to sign in', await hasText(q, /Password saved/, 30_000));
      await q.getByRole('link', { name: 'Sign in' }).click();
      await q.waitForURL((u) => u.pathname === '/login', { timeout: 30_000 }).catch(() => {});
      await q.locator('#signin-email').waitFor({ timeout: 30_000 });
      check('the sign-in page confirms the new password', await hasText(q, /Password saved/, 10_000));
      await q.fill('#signin-email', email);
      await q.fill('#signin-password', firstPassword);
      await q.locator('form button[type="submit"]').first().click();
      check('the old password no longer works', await hasText(q, /incorrect|invalid|failed/i, 20_000));
      await q.fill('#signin-password', newPassword);
      await q.locator('form button[type="submit"]').first().click();
      await q.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 }).catch(() => {});
      check('the new password works', !path_(q).startsWith('/login'), path_(q));
      await open(q, rel);
      const fields2 = q.locator('input[type="password"]');
      if (await fields2.count()) {
        for (let i = 0; i < (await fields2.count()); i += 1) await fields2.nth(i).fill(newPassword);
        await q.locator('form button[type="submit"]').first().click();
      }
      check('a used reset link is refused', await hasText(q, /expired|invalid|used|no longer/i, 15_000));
      await r.context.close();
    } else if (API_LOG) check('reset link found in the mail log', false, 'no link');
  });

  await guarded('group invite', async () => {
    const a = await newSession(browser);
    const p = await a.context.newPage();
    await signIn(p, ADMIN);
    const groups = await api(p, a, 'GET', '/groups?limit=20');
    const items = groups.body?.data?.items ?? groups.body?.data ?? [];
    const group = (Array.isArray(items) ? items : []).find((g) => g.tenantId);
    if (!group) {
      note('no organization group to invite to');
      await a.context.close();
      return;
    }
    await open(p, `/groups/${group.id}`);
    const tab = p.getByRole('tab', { name: /Members/ });
    if (await tab.count()) await tab.first().click();
    const invitee = `journey-invite+${stamp}@example.com`;
    const field = p.getByLabel('Invitee email');
    await field.waitFor({ timeout: 15_000 });
    const button = p.getByRole('button', { name: 'Invite', exact: true });
    await field.fill('not-an-email');
    check('invalid invite address disables the action', await button.isDisabled());
    await field.fill(invitee);
    offset = logSize();
    await button.dblclick();
    const confirmed = await hasText(p, /No email is sent|Invitation sent/, 30_000);
    check('group invite says truthfully what happened', confirmed);
    await p.waitForTimeout(1_500);
    const reqs = calls(a, 'POST', /groups\/[^/]+\/invites?$/);
    check('double click sends one invite', reqs.length === 1, reqs.map((r) => `${r.status}`).join());
    if (API_LOG) check('group invites send no mail, as the screen says', mailsTo(logSince(offset), invitee).length === 0, mailsTo(logSince(offset), invitee).join('|').slice(0, 160));
    await field.fill(invitee);
    await button.click();
    await p.waitForTimeout(2_000);
    await settle(p);
    const invites = await api(p, a, 'GET', `/groups/${group.id}/invites`);
    const list = invites.body?.data?.items ?? invites.body?.data ?? [];
    check('inviting the same address again makes no second invitation', Array.isArray(list) && list.filter((i) => i.inviteeEmail === invitee).length === 1, JSON.stringify(calls(a, 'POST', /groups\/[^/]+\/invites?$/).map((c) => c.status)));
    const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false,"error":{"code":"X","message":"Invitation failed."}}' });
    await p.route('**/proxy-api/groups/*/invite*', fail);
    await field.fill(`journey-fail+${stamp}@example.com`);
    await button.click();
    check('invite failure is reported', await hasText(p, /Invitation failed|could not/i, 10_000), '', 'simulated');
    await p.unroute('**/proxy-api/groups/*/invite*', fail);

    // The mailed invite: a traveler account for a pilgrim record.
    const inviteMail = `journey-traveler+${stamp}@example.com`;
    const created = await api(p, a, 'POST', '/pilgrims', { firstName: 'Journey', lastName: `Invite${stamp}`, email: inviteMail });
    const pilgrimId = created.body?.data?.id;
    if (!pilgrimId) {
      note('could not create a pilgrim for the traveler invite', JSON.stringify(created.body).slice(0, 200));
    } else {
      await open(p, `/pilgrims/${pilgrimId}`);
      await p.getByRole('tab', { name: /access/i }).click();
      await p.getByRole('button', { name: 'Invite traveler' }).click();
      const dialog = p.getByRole('dialog');
      await dialog.waitFor({ timeout: 15_000 });
      await dialogState(p, 'invite traveler');
      const failSend = (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'MAIL_UNAVAILABLE', message: 'Email delivery is not configured on this service.' } }) });
      await p.route('**/proxy-api/pilgrims/*/account-links', (route, request) => (request.method() === 'POST' ? failSend(route) : route.continue()));
      await dialog.getByRole('button', { name: 'Send invitation' }).click();
      check('a failed invite says so and the dialog stays', await hasText(p, /Email delivery is not configured/, 15_000) && (await dialog.isVisible()), '', 'simulated');
      await p.unroute('**/proxy-api/pilgrims/*/account-links');
      offset = logSize();
      a.traffic.length = 0;
      const answered = p.waitForResponse((r) => r.request().method() === 'POST' && /account-links$/.test(r.url()), { timeout: 30_000 }).catch(() => null);
      await dialog.getByRole('button', { name: 'Send invitation' }).dblclick();
      const response = await answered;
      check('invite accepted by the server', response && response.status() < 300, response?.status());
      check('confirmation names the address', await p.locator('[data-sonner-toast]').filter({ hasText: `Invitation sent to ${inviteMail}` }).first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false), await p.locator('[data-sonner-toast]').allTextContents().then((t) => t.join(' | ')));
      await p.waitForTimeout(1_500);
      const posted = a.traffic.filter((t) => t.method === 'POST' && /account-links$/.test(t.url));
      check('double click sends one invitation', posted.length === 1, posted.map((r) => `${r.status} ${r.url}`).join());
      if (API_LOG) check('one invitation mail logged', mailsTo(logSince(offset), inviteMail).length === 1, mailsTo(logSince(offset), inviteMail).join('|').slice(0, 160));
      await settle(p);
      offset = logSize();
      const resendInvite = p.getByRole('button', { name: 'Resend' });
      if (await resendInvite.count()) {
        const resendOnce = async () => {
          const resent = p.waitForResponse((r) => /account-links\/[^/]+\/resend$/.test(r.url()), { timeout: 30_000 }).catch(() => null);
          await resendInvite.first().click();
          return resent;
        };
        const early = await resendOnce();
        check('an immediate resend is refused and says to wait', early?.status() === 409 && (await p.locator('[data-sonner-toast]').filter({ hasText: /Wait a minute/ }).first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false)), early?.status());
        await p.waitForTimeout(1_000);
        if (API_LOG) check('the refused resend sent no mail', mailsTo(logSince(offset), inviteMail).length === 0);
        await p.waitForTimeout(62_000);
        const reply = await resendOnce();
        check('a later resend is accepted', reply && reply.status() < 300, reply?.status());
        check('resend confirms the old link stopped working', await p.locator('[data-sonner-toast]').filter({ hasText: /previous link no longer works/ }).first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false));
        await p.waitForTimeout(1_000);
        if (API_LOG) check('resend logged one more mail', mailsTo(logSince(offset), inviteMail).length === 1, '');
      }
      const withdraw = p.getByRole('button', { name: 'Withdraw' });
      if (await withdraw.count()) {
        await withdraw.first().click();
        const confirmDialog = p.getByRole('dialog');
        await confirmDialog.locator('#traveler-revoke-reason').fill('Journey cleanup');
        await confirmDialog.getByRole('button', { name: /Withdraw/ }).last().click();
        await confirmDialog.waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => {});
      }
      await api(p, a, 'DELETE', `/pilgrims/${pilgrimId}`);
    }
    await a.context.close();
  });
  await s.context.close();
}

// ─── Golden journeys (C12) ────────────────────────────────────────────────────
// One operator, start to finish, through the screens a person uses: booking →
// invoice from the booking → sandbox card payment → refund, with the server state
// read back after each step. Then a traveler invitation followed through the link
// in the logged mail to an accepted, then revoked, account link. The visa document
// chain (upload, open, delete) is the `documents` section.
async function goldenJourney(browser) {
  section = 'golden';
  const s = await newSession(browser);
  const page = await s.context.newPage();
  const landed = await signIn(page, ADMIN);
  check('operator signs in through the form', !landed.startsWith('/login'), landed);
  const stamp = Date.now();
  const marker = `Golden journey ${stamp}`;
  let bookingId = null;
  let invoiceId = null;
  const booking = async () => (await api(page, s, 'GET', `/bookings/${bookingId}`)).body?.data;

  await guarded('booking', async () => {
    await open(page, '/bookings');
    await page.getByRole('button', { name: 'New booking' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Create booking' }).waitFor({ timeout: 20_000 });
    await dialog.locator('label', { hasText: 'Negotiated total' }).locator('input').fill('1000');
    await dialog.locator('label', { hasText: /^Status/ }).locator('select').selectOption('CONFIRMED');
    await dialog.locator('label', { hasText: 'Notes' }).locator('textarea').fill(marker);
    const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/proxy-api\/bookings$/.test(r.url()), { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Create booking' }).click();
    const response = await created;
    const body = await response.json().catch(() => null);
    bookingId = body?.data?.id ?? null;
    check('booking created through the form', response.status() < 300 && !!bookingId, `${response.status()} ${bookingId}`);
    check('the screen confirms the booking', await hasText(page, /Booking created/, 15_000));
    const b = await booking();
    check('server holds the booking as entered', b?.status === 'CONFIRMED' && Number(b?.totalAmountCents) === 100_000 && b?.notes === marker, `${b?.status} ${b?.totalAmountCents}`);
  });
  if (!bookingId) return s.context.close();

  await guarded('invoice from booking', async () => {
    await open(page, `/bookings/${bookingId}`);
    await page.getByRole('tab', { name: /payment/i }).first().click();
    await page.getByRole('button', { name: 'Create invoice from booking' }).dblclick();
    await page.waitForURL(/\/finance\/invoices\/[^/]+$/, { timeout: 30_000 });
    await settle(page);
    invoiceId = path_(page).split('/').pop();
    const gen = calls(s, 'POST', /bookings\/[^/]+\/generate-invoice$/);
    check('double click sent one generate-invoice request', gen.length === 1, gen.map((g) => `${g.status} ${g.url}`).join(' | '));
    const inv = await invoiceState(page, s, invoiceId);
    check('draft invoice created from the booking', inv?.status === 'DRAFT' && Number(inv?.totalCents) === 100_000 && (inv?.bookingId ?? inv?.booking?.id) === bookingId, `${inv?.status} ${inv?.totalCents} booking ${inv?.bookingId ?? inv?.booking?.id}`);
    const list = await api(page, s, 'GET', `/finance/invoices?bookingId=${bookingId}&limit=20`);
    const items = (list.body?.data?.items ?? list.body?.data ?? []).filter((i) => (i.bookingId ?? i.booking?.id) === bookingId && !['VOID', 'CANCELLED'].includes(i.status));
    check('double click made one live invoice for the booking', items.length === 1, items.map((i) => `${i.invoiceRef}:${i.status}`).join());
    await paymentsTab(page);
    await page.getByRole('button', { name: /^Issue/ }).first().click();
    const confirm = page.getByRole('dialog');
    if (await confirm.count()) await confirm.getByRole('button', { name: /Issue/ }).last().click();
    await settle(page);
    const issued = await invoiceState(page, s, invoiceId);
    check('invoice issued', ['SENT', 'ISSUED'].includes(issued?.status), issued?.status);
  });
  if (!invoiceId) return s.context.close();
  const invoicePath = `/finance/invoices/${invoiceId}`;

  await guarded('sandbox payment', async () => {
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.locator('#card-amount').fill('1000');
    await page.getByRole('button', { name: 'Continue to secure payment' }).click();
    await page.getByRole('button', { name: /Complete test payment of/ }).waitFor({ timeout: 30_000 });
    await page.getByRole('button', { name: /Complete test payment of/ }).click();
    check('the screen confirms the payment', await hasText(page, /Payment confirmed/, 30_000));
    await shot(page, 'golden-payment-confirmed');
    const inv = await invoiceState(page, s, invoiceId);
    check('server: invoice paid in full', Number(inv?.paidCents) === 100_000 && inv?.status === 'PAID', `${inv?.paidCents} ${inv?.status}`);
    await page.waitForTimeout(1_000);
    const b = await booking();
    check('server: the booking follows the invoice', Number(b?.paidAmountCents) === 100_000, `booking paid ${b?.paidAmountCents} ${b?.status} ${b?.paymentStatus ?? ''}`);
  });

  await guarded('refund', async () => {
    await open(page, invoicePath);
    await paymentsTab(page);
    await page.getByRole('button', { name: /^Refund payment of/ }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('label', { hasText: 'Amount' }).locator('input').fill('250');
    await dialog.locator('label', { hasText: 'Reason' }).locator('input').fill('Golden journey partial refund');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
    await settle(page);
    await shot(page, 'golden-refunded');
    const inv = await invoiceState(page, s, invoiceId);
    const pay = inv?.payments?.find((p) => p.status === 'COMPLETED' || /REFUND/.test(p.status));
    check('server: 250.00 refunded on the payment', Number(pay?.refundedCents ?? inv?.refundedCents) === 25_000, `payment ${pay?.status} refunded ${pay?.refundedCents}; invoice ${inv?.status}`);
    await page.waitForTimeout(1_000);
    const b = await booking();
    note('booking after the refund', `paid ${b?.paidAmountCents} status ${b?.status} ${b?.paymentStatus ?? ''}`);
  });

  await guarded('traveler invitation link', async () => {
    const created = await api(page, s, 'POST', '/pilgrims', { firstName: 'Golden', lastName: `Traveler${stamp}`, email: TRAVELER });
    const pilgrimId = created.body?.data?.id;
    if (!pilgrimId) {
      check('pilgrim record for the invitation', false, JSON.stringify(created.body).slice(0, 200));
      return;
    }
    try {
      await open(page, `/pilgrims/${pilgrimId}`);
      await page.getByRole('tab', { name: /access/i }).click();
      await page.getByRole('button', { name: 'Invite traveler' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor({ timeout: 15_000 });
      const offset = logSize();
      s.traffic.length = 0;
      await dialog.getByRole('button', { name: 'Send invitation' }).dblclick();
      const toasts = page.locator('[data-sonner-toast]').filter({ hasText: `Invitation sent to ${TRAVELER}` });
      await toasts.first().waitFor({ timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(1_500);
      check('double-clicked invite shows one confirmation (C10)', (await toasts.count()) === 1, `${await toasts.count()} toasts`);
      check('and sends one request', calls(s, 'POST', /account-links$/).length === 1, calls(s, 'POST', /account-links$/).map((c) => c.status).join());
      if (!API_LOG) {
        note('API_LOG not set: the mailed link cannot be followed');
        return;
      }
      await page.waitForTimeout(1_000);
      const mail = logSince(offset);
      const m = mail.match(/travel-plan\/link\?token=([^\s"'<>]+)/);
      check('invitation mail logged with a link', !!m, mailsTo(mail, TRAVELER).join('|').slice(0, 160));
      if (!m) return;
      const t = await newSession(browser);
      const tp = await t.context.newPage();
      await signIn(tp, TRAVELER);
      await tp.goto(`${BASE}/travel-plan/link?token=${m[1]}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await settle(tp);
      check('the link shows the invitation to the traveler', await hasText(tp, /Accept and link my account/, 20_000), (await text(tp)).slice(0, 200));
      check('the token is removed from the address bar', !new URL(tp.url()).search.includes('token='), tp.url());
      await tp.getByRole('button', { name: 'Accept and link my account' }).click();
      check('traveler accepts and the account is linked', await hasText(tp, /Your account is linked/, 20_000));
      await shot(tp, 'golden-traveler-linked');
      await open(page, `/pilgrims/${pilgrimId}`);
      await page.getByRole('tab', { name: /access/i }).click();
      check('operator sees the link as active', await hasText(page, /Linked to/, 15_000));
      await page.getByRole('button', { name: 'Revoke access' }).click();
      const revoke = page.getByRole('dialog');
      await revoke.locator('#traveler-revoke-reason').fill('Golden journey cleanup');
      await revoke.getByRole('button', { name: 'Revoke access' }).click();
      check('operator revokes access', await hasText(page, /Access revoked/, 15_000));
      await t.context.close();
    } finally {
      await api(page, s, 'DELETE', `/pilgrims/${pilgrimId}`);
    }
  });
  await s.context.close();
}

// ─── Role journeys ────────────────────────────────────────────────────────────
const ROLES = [
  { email: SUPER, role: 'SUPER_ADMIN', search: ['/admin-users', 'Search'], profile: true },
  { email: ADMIN, role: 'OPERATOR_ADMIN', search: ['/pilgrims', 'Search'], profile: true },
  { email: STAFF, role: 'OPERATOR_STAFF', search: ['/pilgrims', 'Search'], profile: true },
  { email: FINANCE, role: 'FINANCE_MANAGER', search: ['/finance-payments', /Invoice, customer/], profile: true },
  { email: VISA, role: 'VISA_OFFICER', search: ['/visa-requests', /Search/], profile: true },
  { email: HOTEL, role: 'HOTEL_MANAGER', search: ['/hotels', /Search/], profile: true },
  { email: TRANSPORT, role: 'TRANSPORT_MANAGER', search: ['/transport/vehicles', /Search/], profile: true },
  { email: VISA_AGENCY, role: 'VISA_OFFICER@fastvisa', search: ['/visa-requests', /Search/], profile: true },
  { email: TRAVELER, role: 'PILGRIM', search: ['/marketplace', /Search/], profile: true },
];

async function crudFor(role, page, s) {
  const stamp = Date.now();
  if (role === 'OPERATOR_ADMIN' || role === 'OPERATOR_STAFF') {
    await open(page, '/groups');
    const create = page.getByRole('button', { name: 'New group' });
    if (!(await create.count())) return note(`${role}: cannot create groups (no action offered)`);
    await create.first().click();
    const dialog = page.getByRole('dialog');
    check(`${role}: empty group form cannot be submitted`, await dialog.getByRole('button', { name: 'Create group' }).isDisabled());
    const name = `Journey group ${stamp}`;
    await dialog.locator('input').first().fill(name);
    const before = calls(s, 'POST', /\/groups$/).length;
    await dialog.getByRole('button', { name: 'Create group' }).dblclick();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
    await settle(page);
    check(`${role}: create group, double click creates one`, calls(s, 'POST', /\/groups$/).length === before + 1 && (await hasText(page, new RegExp(name), 15_000)), calls(s, 'POST', /\/groups$/).map((c) => c.status).join());
    const listed = await api(page, s, 'GET', `/groups?search=${encodeURIComponent(name)}&limit=5`);
    const items = listed.body?.data?.items ?? listed.body?.data ?? [];
    const group = (Array.isArray(items) ? items : []).find((g) => g.name === name);
    if (group) {
      await open(page, `/groups/${group.id}`);
      await page.getByRole('tab', { name: 'Settings' }).click();
      const newName = `${name} edited`;
      await page.getByLabel('Name', { exact: true }).fill(newName);
      const saved = page.waitForResponse((r) => ['PATCH', 'PUT'].includes(r.request().method()) && r.url().includes(`/groups/${group.id}`), { timeout: 30_000 }).catch(() => null);
      await page.getByRole('button', { name: 'Save changes' }).click();
      const reply = await saved;
      check(`${role}: edit group`, reply && reply.status() < 300 && (await api(page, s, 'GET', `/groups/${group.id}`)).body?.data?.name === newName, reply?.status());
      await page.getByRole('button', { name: 'Delete group' }).click();
      await page.getByRole('dialog').getByRole('button', { name: /Delete/ }).last().click();
      await page.waitForURL((u) => u.pathname === '/groups', { timeout: 30_000 }).catch(() => {});
      const gone = await api(page, s, 'GET', `/groups/${group.id}`);
      check(`${role}: delete group`, [403, 404].includes(gone.status), gone.status);
    }
  } else if (role === 'HOTEL_MANAGER') {
    await open(page, '/hotels');
    const add = page.getByRole('button', { name: 'Add hotel' });
    if (!(await add.count())) return note(`${role}: no Add hotel action`);
    await add.first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ timeout: 10_000 });
    const submit = dialog.getByRole('button', { name: /Add hotel|Create|Save/ }).last();
    await submit.click();
    check(`${role}: empty hotel form refused with field errors`, (await dialog.locator('[aria-invalid="true"]').count()) > 0, await dialog.locator('[aria-invalid="true"]').count());
    const name = `Journey Hotel ${stamp}`;
    await dialog.getByLabel('Hotel name *').fill(name);
    const country = dialog.getByLabel('Country code *');
    if (!(await country.inputValue())) await country.fill('SA');
    const before = calls(s, 'POST', /\/hotels$/).length;
    await submit.dblclick();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => {});
    await settle(page);
    const statuses = calls(s, 'POST', /\/hotels$/).slice(before).map((c) => c.status);
    check(`${role}: add hotel, double click creates one`, statuses.length === 1 && statuses[0] < 300, statuses.join());
    check(`${role}: hotel listed`, await hasText(page, new RegExp(name), 15_000));
    const listed = await api(page, s, 'GET', `/hotels?search=${encodeURIComponent(name)}`);
    const items = listed.body?.data?.items ?? listed.body?.data ?? [];
    const hotel = (Array.isArray(items) ? items : []).find((h) => h.name === name);
    if (hotel) {
      await open(page, `/hotels/${hotel.id}`);
      check(`${role}: hotel detail opens`, (await page.locator('h1').first().textContent()).includes(name));
      await page.getByRole('tab', { name: 'Edit' }).click();
      await page.getByLabel('Area / district').fill('Ajyad');
      const writes = () => s.traffic.filter((t) => ['PATCH', 'PUT'].includes(t.method) && /\/hotels\//.test(t.url));
      const saved = writes().length;
      await page.getByRole('button', { name: /^Save/ }).first().click();
      await page.waitForResponse((r) => ['PATCH', 'PUT'].includes(r.request().method()) && /\/hotels\//.test(r.url()), { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(500);
      check(`${role}: edit hotel saved`, writes().length === saved + 1 && writes().at(-1).status < 300, writes().map((w) => w.status).join());
      const removal = page.getByRole('button', { name: /^Archive/ }).first();
      if (await removal.count()) {
        await removal.click();
        await page.getByRole('dialog').getByRole('button', { name: /Archive/ }).last().click();
        await page.waitForURL((u) => u.pathname === '/hotels', { timeout: 30_000 }).catch(() => {});
        await settle(page);
        check(`${role}: archive hotel leaves the detail page`, path_(page) === '/hotels', path_(page));
      } else note(`${role}: no archive action on the hotel`);
    }
  } else if (role === 'TRANSPORT_MANAGER') {
    await open(page, '/transport/vehicles');
    const add = page.getByRole('button', { name: /Add vehicle/ });
    if (!(await add.count())) return note(`${role}: no Add vehicle action`);
    await add.first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Add vehicle' }).click();
    check(`${role}: empty vehicle form refused with field errors`, (await dialog.locator('[aria-invalid="true"]').count()) > 0, await dialog.locator('[aria-invalid="true"]').count());
    const plate = `J${String(stamp).slice(-6)}`;
    await dialog.getByLabel(/plate/i).first().fill(plate);
    const seats = dialog.getByLabel(/capacity|seats/i).first();
    if (await seats.count()) await seats.fill('40');
    const before = calls(s, 'POST', /transport\/vehicles$/).length;
    await dialog.getByRole('button', { name: 'Add vehicle' }).dblclick();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => {});
    await settle(page);
    const statuses = calls(s, 'POST', /transport\/vehicles$/).slice(before).map((c) => c.status);
    check(`${role}: add vehicle, double click creates one`, statuses.length === 1 && statuses[0] < 300, statuses.join());
    const found = await hasText(page, new RegExp(plate), 15_000);
    check(`${role}: vehicle appears in the list`, found, plate);
    const listed = await api(page, s, 'GET', `/transport/vehicles?search=${plate}`);
    const items = listed.body?.data?.items ?? listed.body?.data ?? [];
    const vehicle = (Array.isArray(items) ? items : []).find((v) => v.plateNumber === plate);
    if (vehicle) {
      await open(page, `/transport/vehicles/${vehicle.id}`);
      check(`${role}: vehicle detail opens`, (await page.locator('h1').first().textContent()).includes(plate));
      const remove = page.getByRole('button', { name: /Delete|Retire|Remove/ }).first();
      if (await remove.count()) {
        await remove.click();
        await page.getByRole('dialog').getByRole('button', { name: /Delete|Retire|Remove/ }).last().click();
        await settle(page);
        note(`${role}: vehicle removal result`, path_(page));
      }
    }
  } else if (role === 'PILGRIM') {
    await open(page, '/requests');
    await page.getByRole('button', { name: 'New request' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ timeout: 10_000 });
    const post = dialog.getByRole('button', { name: 'Post request' });
    await post.click();
    check(`${role}: empty request refused`, (await dialog.getByRole('alert').count()) > 0, await dialog.getByRole('alert').first().textContent().catch(() => ''));
    const title = `Journey request ${stamp}`;
    await dialog.locator('input').first().fill(title);
    const before = calls(s, 'POST', /marketplace\/requests$/).length;
    await post.dblclick();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => {});
    await settle(page);
    const statuses = calls(s, 'POST', /marketplace\/requests$/).slice(before).map((c) => c.status);
    if (statuses.length !== 1 || statuses[0] >= 300) {
      check(`${role}: post request, double click creates one`, false, `${statuses.join()} alert: ${await dialog.getByRole('alert').first().textContent().catch(() => '')}`);
      return;
    }
    check(`${role}: post request, double click creates one`, true, statuses.join());
    check(`${role}: request listed`, await hasText(page, new RegExp(title), 15_000));
    await page.getByText(title).first().click();
    await page.waitForURL(/\/requests\/[^/]+$/, { timeout: 30_000 });
    await settle(page);
    check(`${role}: request detail opens`, (await page.locator('h1').first().textContent()).includes(title));
    await page.getByRole('button', { name: 'Close request' }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close request' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => {});
    await settle(page);
    check(`${role}: close request`, await hasText(page, /Closed/, 15_000));
  } else if (role === 'SUPER_ADMIN') {
    await open(page, '/admin-settings');
    check(`${role}: settings page opens`, !!(await page.locator('h1').count()), await page.locator('h1').first().textContent().catch(() => ''));
  } else if (role === 'FINANCE_MANAGER') {
    note(`${role}: create/refund covered by the payments journey`);
  } else if (role.startsWith('VISA_OFFICER')) {
    note(`${role}: document create/delete covered by the documents journey`);
  }
}

async function rolesJourney(browser) {
  section = 'roles';
  const only = process.env.JOURNEY_ROLES?.split(',');
  for (const r of ROLES) {
    if (only && !only.includes(r.role)) continue;
    await guarded(r.role, async () => {
      const s = await newSession(browser);
      const page = await s.context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));
      const landing = await signIn(page, r.email);
      const h1 = await page.locator('h1').first().textContent().catch(() => '');
      check(`${r.role}: landing ${landing} shows its page`, !!h1, h1);
      const server5xx = s.traffic.filter((t) => t.status >= 500);
      check(`${r.role}: landing made no failing server calls`, !server5xx.length, server5xx.map((t) => `${t.status} ${t.url}`).join(' | '));
      await crudFor(r.role, page, s);
      await open(page, r.search[0]);
      const field = page.getByRole('searchbox').or(page.getByPlaceholder(r.search[1])).or(page.getByLabel(r.search[1])).first();
      if (await field.count()) {
        const before = await page.locator('#workspace-main').innerText();
        await field.fill('zzzz-no-such-record');
        await page.waitForTimeout(800);
        await settle(page);
        const after = await page.locator('#workspace-main').innerText();
        if (/\b0 (hotels|tickets)\b/.test(before)) note(`${r.role}: ${r.search[0]} has no records to narrow`);
        else check(`${r.role}: search on ${r.search[0]} narrows the view`, before !== after, after.slice(0, 80).replace(/\s+/g, ' '));
        await field.fill('');
      } else note(`${r.role}: no search field on ${r.search[0]}`);
      await open(page, '/settings');
      await page.getByRole('button', { name: 'Account menu' }).click();
      const menu = page.getByRole('menu');
      await menu.waitFor({ timeout: 10_000 });
      const profileLink = menu.getByRole('menuitem', { name: 'Profile' });
      if (await profileLink.count()) {
        await profileLink.click();
        await page.waitForURL((u) => u.pathname === '/profile', { timeout: 30_000 }).catch(() => {});
        await settle(page);
        check(`${r.role}: profile opens from the account menu`, path_(page) === '/profile' && (await page.locator('[data-access="denied"]').count()) === 0, await page.locator('h1').first().textContent().catch(() => ''));
      } else {
        await page.keyboard.press('Escape');
        note(`${r.role}: the account menu offers no profile (account settings only)`);
      }
      await open(page, '/settings');
      const shown = (await page.locator('#workspace-main').innerText()).toLowerCase();
      check(`${r.role}: account settings names this account`, shown.includes(r.email.toLowerCase()), r.email);
      await page.getByRole('button', { name: 'Sign out' }).first().click();
      await page.waitForURL((u) => u.pathname === '/login', { timeout: 30_000 }).catch(() => {});
      check(`${r.role}: sign out`, path_(page) === '/login', path_(page));
      check(`${r.role}: no uncaught page errors`, !errors.length, errors.join(' | '));
      await s.context.close();
    });
  }
}

// ─── Forms ────────────────────────────────────────────────────────────────────
async function formsJourney(browser) {
  section = 'forms';
  const s = await newSession(browser);
  const page = await s.context.newPage();
  await signIn(page, ADMIN);
  await guarded('pilgrim form', async () => {
    await open(page, '/pilgrims');
    await page.getByRole('button', { name: /Add pilgrim/i }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const save = dialog.getByRole('button', { name: 'Add pilgrim', exact: true }).last();
    const postedEmpty = calls(s, 'POST', /\/pilgrims$/).length;
    check('required fields hold the submit back before any request', (await save.isDisabled()) && postedEmpty === 0, `posts ${postedEmpty}`);
    await shot(page, 'form-pilgrim-required');
    const stamp = Date.now();
    await dialog.getByLabel('First Name').fill('Journey');
    await dialog.getByLabel('Last Name').fill(`Form${stamp}`);
    // API error: stays open, keeps what was typed, says why, allows a retry.
    const reject = (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'VALIDATION', message: 'Passport number is already registered.' } }) });
    await page.route('**/proxy-api/pilgrims', reject);
    await save.click();
    check('API error shown', await hasText(page, /Passport number is already registered/, 10_000), '', 'simulated');
    check('the form keeps its input after the error', (await dialog.getByLabel('Last Name').inputValue()) === `Form${stamp}`, '', 'simulated');
    await page.unroute('**/proxy-api/pilgrims', reject);
    // Loading state, then the duplicate-submit guard.
    let release;
    const held = new Promise((r) => { release = r; });
    const hold = async (route) => { await held; await route.continue(); };
    await page.route('**/proxy-api/pilgrims', hold);
    const before = s.traffic.filter((t) => t.method === 'POST' && /\/pilgrims$/.test(t.url)).length;
    await save.dblclick();
    await page.waitForTimeout(600);
    const busy = (await save.getAttribute('aria-busy')) === 'true' || (await save.isDisabled());
    check('the submit button shows it is working and cannot be pressed again', busy);
    release();
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
    await page.unroute('**/proxy-api/pilgrims', hold);
    await settle(page);
    const posts = s.traffic.filter((t) => t.method === 'POST' && /\/pilgrims$/.test(t.url) && t.status < 300).length - before;
    check('double click created one pilgrim', posts <= 1, posts);
    const list = await api(page, s, 'GET', `/pilgrims?search=Form${stamp}&limit=5`);
    const items = list.body?.data?.items ?? list.body?.data ?? [];
    check('exactly one record on the server', Array.isArray(items) && items.filter((i) => (i.lastNameEn ?? '').includes(`Form${stamp}`)).length === 1, items.length);
    // Tidy the record this journey made.
    const made = (Array.isArray(items) ? items : [])[0];
    if (made) await api(page, s, 'DELETE', `/pilgrims/${made.id}`);
  });
  await guarded('login form', async () => {
    const c = await newSession(browser);
    const p = await c.context.newPage();
    await open(p, '/login');
    await p.locator('form button[type="submit"]:not([disabled])').first().waitFor({ timeout: 60_000 });
    await p.locator('form button[type="submit"]').first().click();
    check('empty sign-in stays local and focuses the email field', (await p.evaluate(() => document.activeElement?.id)) === 'signin-email' && !calls(c, 'POST', /auth\/login/).length);
    await p.fill('#signin-email', 'nobody@example.com');
    await p.fill('#signin-password', 'wrong-password-1');
    await p.locator('form button[type="submit"]').first().click();
    const alert = p.getByRole('alert').first();
    const said = await alert.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    check('wrong credentials announce an alert', said, await alert.textContent().catch(() => ''));
    await axeState(p, 'sign-in with an error');
    await c.context.close();
  });
  await guarded('invoice form', async () => {
    await open(page, '/finance');
    const create = page.getByRole('button', { name: 'New invoice' });
    if (!(await create.count())) return note('this role has no New invoice action');
    await create.first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Create|Save/ }).last().click();
    check('missing customer name refused', await hasText(page, /customer name is required/, 3_000));
    await dialog.locator('label', { hasText: 'Customer name' }).locator('input').fill('X');
    await dialog.locator('label', { hasText: 'Subtotal' }).locator('input').fill('-5');
    await dialog.getByRole('button', { name: /Create|Save/ }).last().click();
    check('bad amount refused', await hasText(page, /greater than zero/, 3_000));
    const focusInside = await page.evaluate(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement));
    check('focus stays inside the dialog after an error', focusInside);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
  });
  await s.context.close();
}

// ─── Keyboard and focus, by real key presses ──────────────────────────────────
async function keyboardJourney(browser) {
  section = 'keyboard';
  const s = await newSession(browser);
  const page = await s.context.newPage();
  await signIn(page, ADMIN);
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    const cs = a ? getComputedStyle(a) : null;
    return { tag: a?.tagName, name: (a?.getAttribute('aria-label') ?? a?.textContent ?? '').trim().slice(0, 40), outline: cs ? `${cs.outlineStyle} ${cs.outlineWidth}` : '', shadow: cs?.boxShadow ?? '' };
  });
  await guarded('shell', async () => {
    await open(page, '/dashboard');
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Tab');
    const first = await focused();
    check('first Tab lands on the skip link', /Skip to content/.test(first.name), first.name);
    await shot(page, 'kbd-skip-link');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    const main = await page.evaluate(() => document.activeElement?.id === 'workspace-main' || location.hash === '#workspace-main');
    check('skip link moves to the main region', main);
    // Walk the whole page; every stop needs a visible focus indicator.
    await page.evaluate(() => document.activeElement?.blur());
    const stops = [];
    const invisible = [];
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press('Tab');
      const f = await focused();
      stops.push(f.name);
      const visible = (f.outline && !/^none/.test(f.outline) && !/0px/.test(f.outline)) || (f.shadow && f.shadow !== 'none');
      if (!visible && f.tag !== 'BODY') invisible.push(`${f.tag} ${f.name}`);
    }
    check('all 60 tab stops show a focus indicator', !invisible.length, invisible.slice(0, 8).join(' | '));
    check('tab order reaches navigation and content', stops.length > 10, stops.slice(0, 12).join(' > '));
    await page.keyboard.press('Shift+Tab');
    const back = await focused();
    check('Shift+Tab moves backwards', !!back.name, back.name);
  });
  await guarded('account menu', async () => {
    await open(page, '/dashboard');
    const account = page.getByRole('button', { name: 'Account menu' });
    await account.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await menu.waitFor({ timeout: 5_000 });
    await page.keyboard.press('ArrowDown');
    const item = await focused();
    check('arrow keys move through the account menu', !!item.name, item.name);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden', timeout: 5_000 });
    await page.waitForTimeout(250);
    check('Escape closes the menu and returns focus', (await focused()).name.startsWith('Account menu'), (await focused()).name);
  });
  await guarded('tabs', async () => {
    await open(page, '/requests');
    const tabs = page.getByRole('tab');
    if (await tabs.count()) {
      await tabs.first().focus();
      const a = (await focused()).name;
      await page.keyboard.press('ArrowRight');
      const b = (await focused()).name;
      check('arrow keys move between tabs', a !== b, `${a} → ${b}`);
    } else check('a tablist exists on /requests', false);
  });
  await guarded('mobile navigation', async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page, '/dashboard');
    const opener = page.getByRole('button', { name: 'Open workspace navigation' });
    check('360px: navigation opener exists and is visible', await opener.isVisible());
    await opener.focus();
    await page.keyboard.press('Enter');
    const nav = page.getByRole('dialog');
    await nav.waitFor({ timeout: 5_000 });
    check('360px: navigation opens as a labelled dialog with focus inside', await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      return !!d && d.contains(document.activeElement) && !!(d.getAttribute('aria-labelledby') || d.getAttribute('aria-label'));
    }));
    await shot(page, 'kbd-mobile-nav-360');
    const links = await nav.getByRole('link').count();
    check('360px: navigation offers links', links > 3, links);
    await page.keyboard.press('Escape');
    await nav.waitFor({ state: 'hidden', timeout: 5_000 });
    await page.waitForTimeout(250);
    check('360px: Escape closes it and focus returns to the opener', (await focused()).name === 'Open workspace navigation', (await focused()).name);
    await opener.click();
    await nav.waitFor({ timeout: 5_000 });
    await nav.getByRole('link').nth(1).click();
    await nav.waitFor({ state: 'hidden', timeout: 15_000 });
    check('360px: choosing a link closes the drawer', true, path_(page));
    await page.setViewportSize({ width: 1280, height: 900 });
  });
  await guarded('error announcement', async () => {
    await open(page, '/pilgrims');
    const blocked = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false,"error":{"code":"X","message":"boom"}}' });
    await page.route('**/proxy-api/pilgrims*', blocked);
    await page.getByRole('button', { name: 'Refresh information' }).click();
    const alert = await page.getByRole('alert').first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
    check('a failed load is announced as an alert', alert, await page.getByRole('alert').first().textContent().catch(() => ''), 'simulated');
    await axeState(page, 'list that failed to load');
    const retry = page.getByRole('button', { name: 'Try again' });
    if (await retry.count()) {
      await page.unroute('**/proxy-api/pilgrims*', blocked);
      await retry.first().click();
      await settle(page);
      check('Try again recovers', (await page.getByRole('alert').count()) === 0, '', 'simulated');
    }
  });
  await s.context.close();
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  if (!PASSWORD) {
    console.error('CRAWL_PASSWORD is required.');
    process.exit(2);
  }
  const { chromium } = loadPlaywright();
  const executablePath = process.env.CHROME_PATH || (fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    if (RUN('session')) await sessionJourney(browser);
    if (RUN('payments')) await paymentsJourney(browser);
    if (RUN('csp')) await cspJourney(browser);
    if (RUN('documents')) await documentsJourney(browser);
    if (RUN('email')) await emailJourney(browser);
    if (RUN('roles')) await rolesJourney(browser);
    if (RUN('forms')) await formsJourney(browser);
    if (RUN('keyboard')) await keyboardJourney(browser);
    if (RUN('golden')) await goldenJourney(browser);
  } finally {
    await browser.close();
  }
  section = 'csp';
  check('no CSP violation in any journey', !cspViolations.length, cspViolations.slice(0, 5).join(' || '));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'journeys.json'), JSON.stringify(results, null, 2));
  const scored = results.filter((r) => r.ok !== null);
  const failed = scored.filter((r) => !r.ok);
  console.log(`\n${scored.length - failed.length}/${scored.length} checks passed (${scored.filter((r) => r.kind === 'simulated').length} simulated). Report: ${path.join(OUT, 'journeys.json')}`);
  for (const f of failed) console.log(`  FAIL [${f.section}] ${f.name} — ${f.evidence}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
