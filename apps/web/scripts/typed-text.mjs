#!/usr/bin/env node
/**
 * Types into every form the workspace offers and checks that nothing typed is lost by accident.
 *
 * It signs in once per demo account, opens each page the account may open, its tabs and the forms
 * behind its buttons, and types into the first text field of each form. A form that several
 * accounts share is tried once. For each form it then checks, as a person would meet them:
 *   back      the browser's back button asks "Leave without saving?", and staying keeps the text;
 *   reload    a reload is held up by the browser's own question, and staying keeps the text;
 *   session   the session ends in another tab: a password prompt covers the page, and after signing
 *             in again the page and the text are still there;
 *   untouched the text is taken out again: going back asks nothing.
 * For a search or filter field it checks the opposite: going back asks nothing.
 * It never saves a form.
 *
 * Usage (from apps/web, with the API and a web server running on the demo seed):
 *   CRAWL_PASSWORD=<demo password> node scripts/typed-text.mjs
 *
 * Environment: CRAWL_BASE_URL, CRAWL_PASSWORD, CHROME_PATH and PLAYWRIGHT_CORE_PATH as in route-crawl.mjs;
 *   TYPED_ROLES   comma list of account labels (default: all)
 *   TYPED_ROUTES  only page patterns that contain this text
 *   TYPED_FORMS   only forms whose name contains this text
 *   TYPED_CONCURRENCY  accounts at a time (default 3)
 *   TYPED_OUT     report directory (default <tmp>/uc-typed-text)
 *
 * Exit code 1 when a check fails.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BASE, PASSWORD, api, launch, newSession, settle, signIn } from './lib/browser.mjs';
import { demoAccounts, canOpenRoute, pagePatterns, recordId } from './lib/workspace.mjs';

const OUT_DIR = process.env.TYPED_OUT ?? path.join(os.tmpdir(), 'uc-typed-text');
const ROLES = process.env.TYPED_ROLES?.split(',').map((s) => s.trim()).filter(Boolean);
const CONCURRENCY = Math.max(1, Number(process.env.TYPED_CONCURRENCY ?? 3));

/** Buttons that open a form. The ones that end or remove something are left alone. */
const OPENS = /^(\+ ?)?(new|add|create|invite|record|upload|post|book|request|assign|issue|edit|change|adjust|write|reply|comment|report|schedule|send|update|set|contact|register|make|ask|convert|rate)\b/i;
const LEAVES_ALONE = /delete|remove|archive|cancel|submit|publish|approve|reject|confirm|refund|sign out/i;

/** How many buttons of one kind ("Edit …") are opened on a page; a form met twice is tried once. */
const SAME_KIND = 4;

/** Fields that only narrow what a page shows; nothing in them can be lost. */
const isFilter = (unit) => /^search\b/i.test(unit.field) || (unit.pattern === '/admin-logs' && !unit.opener);

const tried = new Set();
const results = [];

/** Marks the text fields now on screen (in the open dialog if there is one) and returns their names. */
function readFields() {
  const visible = (el) => el.getBoundingClientRect().width > 1 && el.checkVisibility({ visibilityProperty: true });
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
  const root = dialogs.at(-1) ?? document.querySelector('#workspace-main') ?? document.body;
  document.querySelectorAll('[data-typed]').forEach((el) => el.removeAttribute('data-typed'));
  const out = [];
  const groups = [];
  for (const el of root.querySelectorAll('textarea, input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=number], input[type=url]')) {
    if (!visible(el) || el.disabled || el.readOnly || el.matches('[role=search] *, [data-not-work] *, [role=combobox]')) continue;
    const name = (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.placeholder || el.name || el.id || 'field').trim().replace(/\s+/g, ' ').slice(0, 50);
    // One field stands for its form, or for the card it is in when there is no form.
    const form = el.closest('form, [role=dialog]');
    const card = form ?? el.closest('section, fieldset, .uc-card, .rounded-xl, .rounded-2xl') ?? root;
    if (!groups.includes(card)) groups.push(card);
    el.setAttribute('data-typed', String(out.length));
    out.push({ name, form: groups.indexOf(card), inForm: !!form });
  }
  return { dialog: dialogs.length > 0, fields: out };
}
const firstPerForm = (fields) => fields.filter((f, i) => fields.findIndex((o) => o.form === f.form) === i);

/** Names of the controls in the page that match; with `wanted`, marks that one for clicking. */
function readControls({ kind, opens, leaves, wanted }) {
  const root = document.querySelector('#workspace-main') ?? document.body;
  const names = [];
  for (const el of root.querySelectorAll(kind === 'tab' ? '[role="tab"]' : 'button:not([disabled]):not([type=submit])')) {
    const name = (el.getAttribute('aria-label') ?? el.innerText ?? '').trim().replace(/\s+/g, ' ');
    if (!name || el.getBoundingClientRect().width <= 0) continue;
    if (kind !== 'tab' && (!new RegExp(opens, 'i').test(name) || new RegExp(leaves, 'i').test(name))) continue;
    if (wanted === name) {
      document.querySelectorAll('[data-typed-click]').forEach((o) => o.removeAttribute('data-typed-click'));
      el.setAttribute('data-typed-click', '');
      return true;
    }
    names.push(name);
  }
  return wanted ? false : names;
}
/** "Edit Amina" and "Edit Omar" open the same form: the name without what belongs to the record. */
const kindOf = (opener) => opener.replace(/^(edit|change|adjust|rate|update) .*$/i, '$1').replace(/[\d#].*$/, '').trim();
const controls = (page, kind, wanted) => page.evaluate(readControls, { kind, opens: OPENS.source, leaves: LEAVES_ALONE.source, wanted });
async function press(page, kind, name) {
  if (!(await controls(page, kind, name))) throw new Error(`"${name}" is not on the page any more`);
  await page.locator('[data-typed-click]').first().click({ timeout: 10_000 });
  await settle(page);
}

/** Opens a page the way a menu does, so that there is a page of the workspace to go back to. */
async function openPage(page, home, url) {
  await page.goto(`${BASE}${home === url ? '/settings' : home}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await settle(page);
  await page.evaluate((to) => window.next.router.push(to), url);
  await page.waitForURL((u) => u.pathname === url, { timeout: 30_000 });
  await settle(page);
}
async function openForm(page, account, unit) {
  await openPage(page, account.home, unit.url);
  if (unit.tab) await press(page, 'tab', unit.tab);
  if (unit.opener) await press(page, 'button', unit.opener);
  const { fields } = await page.evaluate(readFields);
  const at = fields.findIndex((f) => f.name === unit.field);
  if (at < 0) throw new Error(`the field "${unit.field}" did not appear again`);
  return page.locator(`[data-typed="${at}"]`);
}

async function tryForm(session, page, account, unit) {
  const question = page.getByText('Leave without saving?').first();
  const cover = page.locator('[data-sign-in-again]');
  const here = () => new URL(page.url()).pathname === unit.url;
  let field = await openForm(page, account, unit);
  const before = await field.inputValue();
  const number = (await field.getAttribute('type')) === 'number';
  const type = async () => {
    await field.click();
    await field.press('End');
    await field.pressSequentially(number ? '7' : 'qa');
    return field.inputValue();
  };
  let typed = await type();
  if (typed === before) throw new Error('typing changed nothing');
  if (isFilter(unit)) {
    await page.evaluate(() => history.back());
    await page.waitForFunction((url) => location.pathname !== url, unit.url, { timeout: 5_000 }).catch(() => {});
    return { filter: (await question.isVisible()) ? 'asked about a search or filter' : here() ? 'back did nothing' : 'ok' };
  }
  const kept = async () => here() && (await field.count()) === 1 && (await field.inputValue()) === typed;
  const found = {};

  await page.evaluate(() => history.back());
  const asked = await question.waitFor({ timeout: 4_000 }).then(() => true, () => false);
  if (asked) await page.getByRole('button', { name: /^(stay|cancel|keep)/i }).last().click();
  await page.waitForTimeout(300);
  found.back = !asked ? 'left without asking' : (await kept()) ? 'ok' : 'text lost after staying';
  if (found.back !== 'ok') {
    field = await openForm(page, account, unit);
    typed = await type();
  }

  let held = false;
  const onDialog = (d) => { held = held || d.type() === 'beforeunload'; void d.dismiss(); };
  page.on('dialog', onDialog);
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  await page.waitForTimeout(1_500);
  page.off('dialog', onDialog);
  if (!held) await settle(page);
  found.reload = !held ? 'reloaded without asking' : (await kept()) ? 'ok' : 'text lost after staying';
  if (found.reload !== 'ok') {
    field = await openForm(page, account, unit);
    typed = await type();
  }

  // The session ends: another tab of this browser finds out first and tells this one.
  await session.context.clearCookies();
  const other = await session.context.newPage();
  await other.goto(`${BASE}${account.home}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  const prompted = await Promise.any([cover.waitFor({ timeout: 20_000 }).then(() => true), page.waitForURL((u) => u.pathname === '/login', { timeout: 20_000 }).then(() => false)]).catch(() => false);
  await other.close();
  if (!prompted) {
    found.session = `no password prompt, page ${new URL(page.url()).pathname}`;
    await signIn(page, account.email);
    field = await openForm(page, account, unit);
    typed = await type();
  } else {
    await cover.locator('input[type=password]').fill(PASSWORD);
    await cover.locator('button[type=submit]').click();
    const closed = await cover.waitFor({ state: 'detached', timeout: 60_000 }).then(() => true, () => false);
    if (!closed) throw new Error(`the password prompt stayed: ${(await cover.innerText()).slice(0, 200)}`);
    await settle(page);
    const { status } = await api(page, session, 'GET', '/auth/me');
    found.session = !(await kept()) ? 'text lost after signing in again' : status === 200 ? 'ok' : `the page works on without a session (${status})`;
    if (!here() || (await field.count()) !== 1) field = await openForm(page, account, unit);
  }

  await field.fill(before);
  await field.press('End');
  await page.evaluate(() => history.back());
  await page.waitForFunction((url) => location.pathname !== url, unit.url, { timeout: 10_000 }).catch(() => {});
  found.untouched = (await question.isVisible()) ? 'asked although nothing was typed' : here() ? 'back did nothing' : 'ok';
  return found;
}

/** The forms of the page as it is now: those on screen, then those behind its buttons. */
async function formsHere(page, base, reopen) {
  const units = [];
  const inline = firstPerForm((await page.evaluate(readFields)).fields);
  for (const f of inline) units.push({ ...base, opener: '', field: f.name, inForm: f.inForm });
  const seen = new Map();
  for (const opener of await controls(page, 'button')) {
    const kind = kindOf(opener);
    const count = seen.get(kind) ?? 0;
    const key = `${base.pattern}|${base.tab}|${kind} ${count}`;
    seen.set(kind, count + 1);
    if (count >= SAME_KIND || tried.has(key)) continue;
    tried.add(key);
    try {
      await press(page, 'button', opener);
      const now = await page.evaluate(readFields);
      const fresh = now.dialog ? now.fields : now.fields.filter((f) => !inline.some((o) => o.name === f.name));
      for (const f of firstPerForm(fresh)) units.push({ ...base, opener, field: f.name, inForm: f.inForm });
    } catch (e) {
      console.log(`SKIP ${base.pattern} ${base.tab} "${opener}": ${String(e?.message).split('\n')[0]}`);
    }
    await reopen();
  }
  return units;
}

async function runAccount(browser, account) {
  const session = await newSession(browser);
  const page = await session.context.newPage();
  account.home = await signIn(page, account.email);
  const me = (await api(page, session, 'GET', '/auth/me')).body.data;
  const access = { ...me, permissions: me.permissions ?? [], tenantType: me.tenant?.type ?? me.tenantType, tenantSlug: me.tenant?.slug ?? me.tenantSlug };
  for (const { pattern, workspace } of pagePatterns()) {
    if (!workspace || (process.env.TYPED_ROUTES && !pattern.includes(process.env.TYPED_ROUTES))) continue;
    let units = [];
    try {
      if (!canOpenRoute(access, pattern)) continue;
      let url = pattern;
      if (pattern.includes('[')) {
        const id = await recordId(page, session, pattern);
        if (!id) continue;
        url = pattern.replace(/\[[^/]+\]/, id);
      }
      await openPage(page, account.home, url);
      if (await page.locator('[data-access="denied"]').count()) continue;
      for (const tab of [null, ...(await controls(page, 'tab'))]) {
        const reopen = async () => {
          await openPage(page, account.home, url);
          if (tab) await press(page, 'tab', tab);
        };
        if (tab) await press(page, 'tab', tab);
        units.push(...(await formsHere(page, { pattern, url, tab: tab ?? '' }, reopen)));
      }
    } catch (e) {
      console.log(`SKIP ${account.label} ${pattern}: ${String(e?.message).split('\n')[0]}`);
    }
    for (const unit of units) {
      const name = [unit.pattern, unit.tab && `tab ${unit.tab}`, unit.opener && `"${unit.opener}"`, `field ${unit.field}`].filter(Boolean).join(' › ');
      const key = `${unit.pattern}|${kindOf(unit.opener)}|${unit.field}`;
      if (tried.has(key) || (process.env.TYPED_FORMS && !name.includes(process.env.TYPED_FORMS))) continue;
      tried.add(key);
      let found;
      try {
        found = await tryForm(session, page, account, unit);
      } catch (e) {
        found = { script: String(e?.message ?? e).split('\n')[0] };
        // Whatever state that left behind, the next form starts signed in.
        await session.context.clearCookies();
        await page.goto('about:blank');
        await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
        await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
        await signIn(page, account.email);
      }
      const bad = Object.entries(found).filter(([, v]) => v !== 'ok');
      results.push({ account: account.label, name, inForm: unit.inForm, ...found, ok: !bad.length });
      console.log(`${bad.length ? 'FAIL' : 'PASS'} [${account.label}] ${name}${unit.inForm ? '' : ' (not in a form)'}${bad.length ? `: ${bad.map(([k, v]) => `${k}: ${v}`).join('; ')}` : ''}`);
    }
  }
  await session.context.close();
}

const browser = await launch();
const queue = demoAccounts().filter((a) => !ROLES || ROLES.includes(a.label));
let broken = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  for (let account = queue.shift(); account; account = queue.shift()) {
    await runAccount(browser, account).then(() => console.log(`DONE ${account.label}`), (e) => {
      broken += 1;
      console.log(`FAIL [${account.label}] stopped: ${String(e?.message ?? e).split('\n')[0]}`);
    });
  }
}));
await browser.close();
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length} forms: ${results.length - failed} passed, ${failed} failed. Report: ${OUT_DIR}/report.json`);
process.exit(failed || broken ? 1 : 0);
