#!/usr/bin/env node
/**
 * Layout passes the route crawl does not make (C7, C8):
 *
 *   zoom  200% browser zoom: a 1280×900 window at 200% lays the page out in a
 *         640×450 CSS-pixel viewport, which is what this pass renders.
 *   rtl   right-to-left: the page with <html dir="rtl" lang="ar"> at 1280 and 390.
 *         The app ships English only, so this shows what an Arabic or Urdu
 *         translation would inherit from the layout.
 *
 * On each key page it records the problems route-crawl.mjs counts (document
 * overflow, controls outside the viewport or clipped), and for rtl also controls
 * that still sit on the physical left of their row, then saves a screenshot.
 *
 * Usage (from apps/web, with the API and a web server running):
 *
 *   CRAWL_PASSWORD=<demo password> node scripts/layout-pass.mjs zoom rtl
 *
 * Environment: CRAWL_BASE_URL, CRAWL_PASSWORD, LAYOUT_OUT (report + screenshots),
 * CHROME_PATH / PLAYWRIGHT_CORE_PATH as in route-crawl.mjs. Exit code 1 on any problem.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const BASE = (process.env.CRAWL_BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '');
const PASSWORD = process.env.CRAWL_PASSWORD ?? '';
const OUT = process.env.LAYOUT_OUT ?? path.join(os.tmpdir(), 'uc-layout-pass');
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ['zoom', 'rtl'];

const PAGES = [
  { role: 'anonymous', paths: ['/', '/login', '/signup', '/pricing'] },
  { role: 'admin@alharamain.sa', paths: ['/dashboard', '/pilgrims', '/bookings', '/finance', '/compliance', '/settings'] },
  { role: 'traveler@umrahconnect.dev', paths: ['/travel-plan', '/marketplace'] },
];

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

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[role="status"] .animate-spin, .animate-pulse'), null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(400);
}

async function signIn(page, email) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.locator('form button[type="submit"]:not([disabled])').first().waitFor({ timeout: 60_000 });
  await page.fill('#signin-email', email);
  await page.fill('#signin-password', PASSWORD);
  await page.locator('form button[type="submit"]').first().click();
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && new URL(page.url()).pathname.startsWith('/login')) {
    if (await page.locator('#signin-workspace').count()) {
      const value = await page.locator('#signin-workspace option:not([value=""])').first().getAttribute('value');
      await page.selectOption('#signin-workspace', value);
      await page.locator('form button[type="submit"]').first().click();
    }
    await page.waitForTimeout(400);
  }
  if (new URL(page.url()).pathname.startsWith('/login')) throw new Error(`sign-in of ${email} did not leave /login`);
}

/** The route crawl's fit rules, plus (rtl only) rows whose first control is still on the left. */
function layoutProblems(rtl) {
  const vw = document.documentElement.clientWidth;
  const problems = [];
  if (document.documentElement.scrollWidth > vw + 1) problems.push(`document overflow +${document.documentElement.scrollWidth - vw}px`);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const scrollerOf = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const o = getComputedStyle(a).overflowX;
      if ((o === 'auto' || o === 'scroll') && a.scrollWidth > a.clientWidth + 1) return a;
    }
    return null;
  };
  const describe = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label').slice(0, 30)}]` : ''} "${(el.textContent ?? el.getAttribute('placeholder') ?? '').trim().slice(0, 30)}"`;
  const seen = new Set();
  const add = (line) => { if (!seen.has(line)) { seen.add(line); problems.push(line); } };
  for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab]')) {
    if (!visible(el) || el.closest('[data-sonner-toaster]')) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) {
      if (!scrollerOf(el)) add(`control outside viewport: ${describe(el)} (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`);
      continue;
    }
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') break;
      if (cs.overflowX !== 'hidden' && cs.overflowX !== 'clip') continue;
      const p = a.getBoundingClientRect();
      if (r.right > p.right + 2 || r.left < p.left - 2) add(`control clipped: ${describe(el)} by ${a.tagName.toLowerCase()}`);
      break;
    }
  }
  if (rtl) {
    // An icon placed with a physical `left-*` inside a text field overlaps the text once the
    // text starts on the right. Flag inputs whose start padding is on the wrong side.
    for (const input of document.querySelectorAll('input[type=text], input[type=search], input:not([type])')) {
      if (!visible(input)) continue;
      const cs = getComputedStyle(input);
      const icon = input.parentElement?.querySelector(':scope > svg');
      if (icon && icon.getBoundingClientRect().left < input.getBoundingClientRect().left + input.getBoundingClientRect().width / 2 && parseFloat(cs.paddingLeft) > parseFloat(cs.paddingRight) + 8) {
        add(`search icon on the physical left of ${describe(input)}`);
      }
    }
  }
  return problems.slice(0, 15);
}

async function main() {
  const { chromium } = loadPlaywright();
  const executablePath = process.env.CHROME_PATH || (fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  const browser = await chromium.launch({ headless: true, executablePath });
  fs.mkdirSync(OUT, { recursive: true });
  const results = [];
  const variants = [];
  if (MODES.includes('zoom')) variants.push({ mode: 'zoom', viewport: { width: 640, height: 450 }, rtl: false });
  if (MODES.includes('rtl')) {
    variants.push({ mode: 'rtl-1280', viewport: { width: 1280, height: 900 }, rtl: true });
    variants.push({ mode: 'rtl-390', viewport: { width: 390, height: 844 }, rtl: true });
  }
  try {
    for (const group of PAGES) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      try {
        if (group.role !== 'anonymous') await signIn(page, group.role);
      } catch (e) {
        results.push({ role: group.role, mode: '-', path: '/login', problems: [`sign-in failed: ${String(e.message).split('\n')[0]}`] });
        await context.close();
        continue;
      }
      for (const v of variants) {
        for (const p of group.paths) {
          await page.setViewportSize(v.viewport);
          await page.goto(BASE + p, { waitUntil: 'domcontentloaded', timeout: 90_000 });
          await settle(page);
          if (v.rtl) {
            await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
            await page.waitForTimeout(400);
          }
          const problems = await page.evaluate(layoutProblems, v.rtl);
          const finalPath = new URL(page.url()).pathname;
          const file = `${v.mode}-${group.role === 'anonymous' ? 'anon' : group.role.split('@')[0]}${p.replace(/\//g, '_') || '_home'}.png`;
          await page.screenshot({ path: path.join(OUT, file) }).catch(() => {});
          results.push({ role: group.role, mode: v.mode, path: p, finalPath, problems, screenshot: file });
          console.log(`${problems.length ? 'FAIL' : 'PASS'} [${v.mode}] ${group.role} ${p}${finalPath !== p ? ` -> ${finalPath}` : ''}${problems.length ? ` — ${problems.join('; ')}` : ''}`);
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(OUT, 'layout-pass.json'), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => r.problems.length);
  console.log(`\n${results.length - failed.length}/${results.length} page states without layout problems. Report: ${path.join(OUT, 'layout-pass.json')}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
