#!/usr/bin/env node
/**
 * Data-changing workflows through the real screens: every step fills the form or presses the button a
 * person would, then waits for the API's own answer. Complements journeys.mjs (sessions, payments,
 * documents, email, roles) with the community, group, booking, hotel, transport, visa, marketplace,
 * administration and onboarding actions. It creates records and never resets anything: development only.
 *
 * Usage (from apps/web, web and API running, seed.ts + seed-modules.ts + seed-marketplace.ts + seed-demo-roles.ts loaded):
 *
 *   CRAWL_PASSWORD=<demo password> node scripts/workflows.mjs [community moderation groups bookings …]
 *
 * Environment: CRAWL_BASE_URL (default http://localhost:3100), CRAWL_PASSWORD, WORKFLOW_OUT (JSON report and
 * failure screenshots), CHROME_PATH / PLAYWRIGHT_CORE_PATH as in route-crawl.mjs. Exit code 1 on any failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const BASE = (process.env.CRAWL_BASE_URL ?? 'http://localhost:3100').replace(/\/$/, '');
const PASSWORD = process.env.CRAWL_PASSWORD ?? '';
const OUT = process.env.WORKFLOW_OUT ?? path.join(os.tmpdir(), 'uc-workflows');
const ADMIN = 'admin@alharamain.sa';
const STAFF = 'staff@alharamain.sa';
const TRAVELER = 'traveler@umrahconnect.dev';
const HOTEL = 'hotel@makkahgrand.dev';
const TRANSPORT = 'transport@haramaintransport.dev';
const VISA_AGENCY = 'visa@fastvisa.dev';
const FINANCE = 'finance@alharamain.sa';
const SUPER = 'superadmin@umrahconnect.dev';
const stamp = Date.now().toString().slice(-8);
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  for (const c of [process.env.PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean)) {
    try {
      return require(c);
    } catch {
      /* next */
    }
  }
  throw new Error('playwright-core not found');
}

const results = [];
let browser;
function record(section, name, status, detail = '') {
  results.push({ section, name, status, detail: String(detail).slice(0, 500) });
  console.log(`${status} [${section}] ${name}${detail ? ` — ${String(detail).replace(/\s+/g, ' ').slice(0, 320)}` : ''}`);
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page.waitForFunction(() => !/Checking your session…|Opening your workspace…/.test(document.body.innerText), null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(350);
}

class Person {
  constructor(section, email) {
    this.section = section;
    this.email = email;
  }

  static async signIn(section, email, password = PASSWORD) {
    const who = new Person(section, email);
    who.context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = (who.page = await who.context.newPage());
    page.setDefaultTimeout(8_000);
    page.on('request', (r) => {
      const a = r.headers().authorization;
      if (a && r.url().includes('/proxy-api/')) who.bearer = a;
    });
    page.on('response', (r) => {
      if (r.status() >= 500) record(section, `${email}: server error`, 'FAIL', `${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`);
    });
    page.on('pageerror', (e) => record(section, `${email}: page error on ${new URL(page.url()).pathname}`, 'FAIL', e.message));
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await page.locator('form button[type="submit"]:not([disabled])').first().waitFor({ timeout: 30_000 });
    await page.fill('#signin-email', email);
    await page.fill('#signin-password', password);
    await page.locator('form button[type="submit"]').first().click();
    const left = page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
    await Promise.race([left.catch(() => {}), page.locator('#signin-workspace').waitFor({ timeout: 30_000 }).catch(() => {})]);
    if (await page.locator('#signin-workspace').count()) {
      await page.selectOption('#signin-workspace', await page.locator('#signin-workspace option:not([value=""])').first().getAttribute('value'));
      await page.locator('form button[type="submit"]').first().click();
    }
    await left;
    await settle(page);
    return who;
  }

  async open(url) {
    await this.page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
    await settle(this.page);
  }

  get dialog() {
    return this.page.locator('[role="dialog"], [role="alertdialog"]').last();
  }

  button(name, scope = this.page) {
    return scope.getByRole('button', { name, exact: typeof name === 'string' }).first();
  }

  async tab(name) {
    await this.page.getByRole('tab', { name }).first().click();
    await settle(this.page);
  }

  /** Fills labelled controls: a select by value or visible text, anything else by typing. */
  async fill(values, scope = this.page) {
    for (const [label, value] of Object.entries(values)) {
      const field = scope.getByLabel(label).or(scope.locator('label').filter({ hasText: label }).locator('input,select,textarea')).or(scope.getByPlaceholder(label)).first();
      const tag = await field.evaluate((e) => e.tagName);
      if (tag === 'SELECT') {
        if (typeof value === 'number') await field.selectOption({ index: value });
        else if (value instanceof RegExp) await field.selectOption(await field.locator('option').filter({ hasText: value }).first().getAttribute('value'));
        else await field.selectOption(value);
      } else await field.fill(String(value));
    }
  }

  /** The answer of the request that `press` causes. */
  async answer(method, url, press) {
    const reply = this.page.waitForResponse((r) => r.url().includes('/proxy-api/') && r.request().method() === method && url.test(r.url().split('/proxy-api')[1]), { timeout: 10_000 });
    reply.catch(() => {});
    await press();
    const r = await reply;
    const body = await r.json().catch(() => null);
    if (r.status() >= 400) throw new Error(`${method} ${r.url().split('/proxy-api')[1]} answered ${r.status()}: ${body?.error?.message ?? JSON.stringify(body)}`);
    await settle(this.page);
    return body?.data ?? body;
  }

  async api(method, url, body) {
    return this.page.evaluate(
      async ({ method: m, url: u, body: b, authorization }) => {
        const r = await fetch(`/proxy-api${u}`, { method: m, headers: { Authorization: authorization, ...(b ? { 'Content-Type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined });
        return { status: r.status, data: (await r.json().catch(() => null))?.data };
      },
      { method, url, body, authorization: this.bearer },
    );
  }

  async sees(text, timeout = 6_000) {
    await this.page.getByText(text).first().waitFor({ state: 'visible', timeout });
  }

  async gone(text, timeout = 6_000) {
    await this.page.waitForFunction((t) => !(document.querySelector('#workspace-main') ?? document.body).innerText.includes(t), text, { timeout });
  }

  /** One function under test: records passed or failed and lets the section carry on. */
  async step(name, fn) {
    try {
      const value = await fn();
      record(this.section, name, 'PASS');
      return value ?? true;
    } catch (e) {
      const screen = await this.page
        .evaluate(() => {
          const root = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].pop() ?? document.querySelector('#workspace-main') ?? document.body;
          const alerts = [...document.querySelectorAll('[role="alert"],[data-sonner-toast]')].map((a) => a.innerText).join(' / ');
          return `alerts: ${alerts} | controls: ${[...root.querySelectorAll('button,select,input,textarea,[role=tab]')].map((x) => `${x.tagName[0]}:${x.getAttribute('aria-label') || x.labels?.[0]?.innerText?.split('\n')[0] || x.innerText || x.placeholder || ''}`).join(', ')}`;
        })
        .catch(() => '');
      record(this.section, name, 'FAIL', `${String(e.message).split('\n').slice(0, 2).join(' ')} @ ${new URL(this.page.url()).pathname} ${process.env.WORKFLOW_DEBUG ? screen.slice(0, 1500) : ''}`);
      if (process.env.WORKFLOW_DEBUG) console.log(`      ${screen.replace(/\s+/g, ' ').slice(0, 1800)}`);
      fs.mkdirSync(OUT, { recursive: true });
      await this.page.screenshot({ path: path.join(OUT, `${this.section}-${name.replace(/\W+/g, '-').slice(0, 60)}.png`) }).catch(() => {});
      await this.page.keyboard.press('Escape').catch(() => {});
      return null;
    }
  }

  close() {
    return this.context.close();
  }
}

const SECTIONS = {};

// ─── Community ────────────────────────────────────────────────────────────────
SECTIONS.community = async (section) => {
  const [staff, traveler, admin] = await Promise.all([Person.signIn(section, STAFF), Person.signIn(section, TRAVELER), Person.signIn(section, SUPER)]);
  const text = `Workflow post ${stamp}`;
  const card = (who, body = text) => who.page.locator('article').filter({ hasText: body }).first();
  let post;
  await staff.step('publish a post', async () => {
    await staff.open('/social');
    await staff.fill({ 'Write a post': text });
    await staff.page.getByRole('radio', { name: 'Tip' }).click();
    post = await staff.answer('POST', /\/social\/posts$/, () => staff.button('Post').click());
    await staff.sees(text);
  });
  await staff.step('edit own post', async () => {
    await card(staff).getByRole('button', { name: 'Post options' }).click();
    await staff.page.getByRole('menuitem', { name: /edit/i }).click();
    await card(staff).locator('textarea').or(staff.dialog.locator('textarea')).first().fill(`${text} edited`);
    await staff.answer('PUT', /\/social\/posts\/[^/]+$/, () => staff.page.getByRole('button', { name: /^Save/ }).first().click());
    await staff.sees(`${text} edited`);
  });
  await traveler.open('/social');
  await traveler.step('like a post', async () => {
    await traveler.answer('POST', /\/react$/, () => card(traveler).getByRole('button', { name: /^Like/ }).click());
  });
  await traveler.step('save a post and find it under Saved', async () => {
    await traveler.answer('POST', /\/save$/, () => card(traveler).getByRole('button', { name: /^Save post/ }).click());
    await traveler.tab('Saved');
    await traveler.sees(text);
    await traveler.tab('All posts');
  });
  await traveler.step('comment on a post', async () => {
    await card(traveler).getByRole('button', { name: /^Comment/ }).click();
    await card(traveler).getByPlaceholder('Write a comment').first().fill(`Comment ${stamp}`);
    await traveler.answer('POST', /\/comments$/, () => card(traveler).getByRole('button', { name: 'Post comment' }).first().click());
    await traveler.sees(`Comment ${stamp}`);
  });
  await traveler.step('edit own comment', async () => {
    await card(traveler).getByRole('button', { name: /edit/i }).first().click();
    await card(traveler).locator('textarea,input:not([type=file])').first().fill(`Comment ${stamp} edited`);
    await traveler.answer('PUT', /\/comments\/[^/]+$/, () => card(traveler).getByRole('button', { name: /^Save/ }).filter({ hasNotText: /post/i }).first().click());
  });
  await traveler.step('delete own comment', async () => {
    await card(traveler).getByRole('button', { name: /delete/i }).first().click();
    await traveler.answer('DELETE', /\/comments\/[^/]+$/, () => traveler.dialog.getByRole('button', { name: /delete/i }).last().click());
  });
  await traveler.step('report a post', async () => {
    await card(traveler).getByRole('button', { name: 'Post options' }).click();
    await traveler.page.getByRole('menuitem', { name: 'Report post' }).click();
    await traveler.dialog.locator('select').first().selectOption({ index: 1 }).catch(() => traveler.dialog.getByRole('radio').first().click());
    await traveler.answer('POST', /\/social\/reports$/, () => traveler.dialog.getByRole('button', { name: /report|send/i }).last().click());
  });
  await admin.step('moderator removes the reported post', async () => {
    await admin.open('/admin-reports');
    await admin.sees(text);
    await admin.page.getByRole('button', { name: /remove|take down|hide/i }).first().click();
    await admin.answer('PATCH', /\/social\/reports\/[^/]+$/, () => admin.dialog.getByRole('button', { name: /remove|take down|hide|confirm/i }).last().click());
    await traveler.open('/social');
    if (await card(traveler).count()) throw new Error('the removed post is still in the traveler feed');
  });
  await admin.step('moderator restores the post', async () => {
    await admin.button('Actioned').click();
    await settle(admin.page);
    await admin.page.getByRole('button', { name: /restore/i }).first().click();
    await admin.fill({ Reason: 'Restored after review' }, admin.dialog);
    await admin.answer('POST', /\/restore$/, () => admin.dialog.getByRole('button', { name: /restore/i }).last().click());
    await traveler.open('/social');
    await traveler.sees(text);
  });
  await traveler.step('block an author hides their posts', async () => {
    await card(traveler).getByRole('button', { name: 'Post options' }).click();
    await traveler.page.getByRole('menuitem', { name: /^Block/ }).click();
    await traveler.answer('POST', /\/social\/blocks$/, () => traveler.dialog.getByRole('button', { name: /^Block/ }).last().click());
    await traveler.open('/social');
    if (await card(traveler).count()) throw new Error('blocked author is still in the feed');
  });
  await traveler.step('unblock from settings', async () => {
    await traveler.open('/settings');
    const unblock = traveler.page.getByRole('button', { name: /^Unblock/ }).first();
    await unblock.click();
    const confirm = traveler.dialog.getByRole('button', { name: /unblock/i });
    if (await confirm.count()) await confirm.last().click();
    await settle(traveler.page);
    await traveler.open('/social');
    await traveler.sees(text);
  });
  await staff.step('delete own post', async () => {
    await staff.open('/social');
    await card(staff).getByRole('button', { name: 'Post options' }).click();
    await staff.page.getByRole('menuitem', { name: /delete/i }).click();
    await staff.answer('DELETE', /\/social\/posts\/[^/]+$/, () => staff.dialog.getByRole('button', { name: /delete/i }).last().click());
    await staff.gone(`${text} edited`);
  });
  void post;
  await Promise.all([staff.close(), traveler.close(), admin.close()]);
};

// ─── People: connections, messages, profile ───────────────────────────────────
SECTIONS.people = async (section) => {
  const [staff, visa] = await Promise.all([Person.signIn(section, STAFF), Person.signIn(section, VISA_AGENCY)]);
  const row = (who, name) => who.page.locator('li,article,div').filter({ has: who.page.getByRole('button', { name: `Options for ${name}` }) }).last();
  await visa.step('follow a person', async () => {
    await visa.open('/discover');
    const button = visa.page.getByRole('button', { name: /^(Follow|Following|Unfollow)$/ }).first();
    await visa.answer('POST', /\/follow$/, () => button.click());
  });
  await visa.step('send a connection request', async () => {
    await visa.open('/discover');
    await visa.fill({ 'Search people by name or city': 'Sara' });
    await settle(visa.page);
    await visa.answer('POST', /\/connections\/request$/, () => visa.button('Connect').click());
  });
  await staff.step('accept a connection request', async () => {
    await staff.open('/connections');
    await staff.answer('POST', /\/accept$/, () => staff.page.getByRole('button', { name: /^Accept/ }).first().click());
  });
  await staff.step('open a conversation and send a message', async () => {
    await staff.open('/connections');
    await staff.page.getByRole('button', { name: /^Message/ }).or(staff.page.getByRole('link', { name: /^Message/ })).first().click();
    await staff.page.waitForURL(/\/messages/, { timeout: 10_000 });
    await settle(staff.page);
    await staff.page.locator('textarea, input[placeholder*="essage"]').last().fill(`Salam ${stamp}`);
    await staff.answer('POST', /\/messages$/, () => staff.page.getByRole('button', { name: /^Send/ }).first().click());
  });
  await visa.step('receive the message and answer it', async () => {
    await visa.open('/messages');
    await visa.page.getByText(`Salam ${stamp}`).first().click();
    await settle(visa.page);
    await visa.page.locator('textarea, input[placeholder*="essage"]').last().fill(`Wa alaikum ${stamp}`);
    await visa.answer('POST', /\/messages$/, () => visa.page.getByRole('button', { name: /^Send/ }).first().click());
  });
  await visa.step('notifications list and mark all read', async () => {
    await visa.open('/notifications');
    await visa.answer('POST', /\/read-all$/, () => visa.page.getByRole('button', { name: /mark all/i }).first().click());
  });
  await staff.step('remove a connection', async () => {
    await staff.open('/connections');
    await staff.page.getByRole('button', { name: /^(Remove|Disconnect)/ }).first().click();
    await staff.answer('DELETE', /\/connections\/with\//, () => staff.dialog.getByRole('button', { name: /remove|disconnect/i }).last().click());
  });
  await staff.step('save the profile and keep it after reload', async () => {
    await staff.open('/profile');
    await staff.fill({ City: `Makkah ${stamp}` });
    await staff.answer('PUT', /\/social\/accounts\/me$/, () => staff.button('Save profile').click());
    await staff.open('/profile');
    const city = await staff.page.getByLabel('City').first().inputValue();
    if (city !== `Makkah ${stamp}`) throw new Error(`City is "${city}" after reload`);
  });
  await staff.step('save preferences and keep them after reload', async () => {
    await staff.open('/settings');
    const locale = staff.page.locator('#pref-locale');
    const next = (await locale.inputValue()) === 'ar' ? 'en' : 'ar';
    await locale.selectOption(next);
    await staff.answer('PUT', /\/users\/me\/preferences$/, () => staff.button('Save preferences').click());
    await staff.open('/settings');
    if ((await locale.inputValue()) !== next) throw new Error('the language preference was not kept');
    await locale.selectOption('en');
    if (next === 'ar') await staff.answer('PUT', /\/users\/me\/preferences$/, () => staff.button('Save preferences').click());
  });
  void row;
  await Promise.all([staff.close(), visa.close()]);
};

// ─── Trip groups ──────────────────────────────────────────────────────────────
SECTIONS.groups = async (section) => {
  const [admin, traveler] = await Promise.all([Person.signIn(section, ADMIN), Person.signIn(section, TRAVELER)]);
  const name = `Workflow group ${stamp}`;
  let id;
  await admin.step('create a public group', async () => {
    await admin.open('/groups');
    await admin.button('New group').click();
    await admin.dialog.locator('input').first().fill(name);
    const made = await admin.answer('POST', /\/groups$/, () => admin.dialog.getByRole('button', { name: 'Create group' }).click());
    id = made.id;
    await admin.open(`/groups/${id}`);
    await admin.tab('Settings');
    await admin.fill({ Visibility: 'PUBLIC', Capacity: 20 });
    await admin.answer('PUT', /\/groups\/[^/]+$/, () => admin.button('Save changes').click());
  });
  if (!id) return;
  await traveler.step('join a public group', async () => {
    await traveler.open('/social/groups');
    await traveler.fill({ 'Search public groups': name });
    await settle(traveler.page);
    await traveler.answer('POST', /\/join$/, () => traveler.page.getByRole('button', { name: /^Join/ }).first().click());
    await traveler.open(`/social/groups/${id}`);
    await traveler.sees(name);
  });
  await admin.open(`/groups/${id}`);
  await admin.step('invite by email and withdraw', async () => {
    await admin.tab('Members');
    await admin.fill({ 'Invitee email': `invitee+${stamp}@example.com` });
    await admin.answer('POST', /\/invites$/, () => admin.button('Invite').click());
    await admin.page.getByRole('button', { name: 'Withdraw' }).first().click();
    const confirm = admin.dialog.getByRole('button', { name: /withdraw/i });
    await admin.page.waitForTimeout(400);
    if (await confirm.count()) await confirm.last().click();
    await settle(admin.page);
    const invites = await admin.api('GET', `/groups/${id}/invites`);
    if ((invites.data?.items ?? invites.data ?? []).some?.((i) => i.status === 'PENDING')) throw new Error('the invitation is still pending');
  });
  await admin.step('post in the discussion', async () => {
    await admin.tab('Discussion');
    await admin.fill({ 'Write to the group': `Group post ${stamp}` });
    await admin.answer('POST', /\/posts$/, () => admin.button('Post').click());
    await admin.sees(`Group post ${stamp}`);
  });
  await admin.step('create a poll', async () => {
    await admin.tab('Polls');
    await admin.fill({ 'Poll question': `Bus time ${stamp}?`, 'Poll options, one per line': 'Morning\nEvening' });
    await admin.answer('POST', /\/polls$/, () => admin.button('Create poll').click());
    await admin.sees(`Bus time ${stamp}?`);
  });
  await traveler.step('member reads and comments on the discussion', async () => {
    await traveler.open(`/social/groups/${id}`);
    const tab = traveler.page.getByRole('tab', { name: 'Discussion' });
    if (await tab.count()) await tab.click();
    await traveler.sees(`Group post ${stamp}`);
    if (!(await traveler.page.getByPlaceholder('Write a comment').count())) await traveler.page.getByRole('button', { name: /comment/i }).first().click();
    await traveler.page.getByPlaceholder('Write a comment').first().fill(`Member comment ${stamp}`);
    await traveler.answer('POST', /\/comments$/, () => traveler.button('Send').click());
    await traveler.sees(`Member comment ${stamp}`);
  });
  await traveler.step('member votes in the poll', async () => {
    await traveler.tab('Polls');
    await traveler.answer('POST', /\/vote$/, () => traveler.page.getByRole('button', { name: /^Morning/ }).click());
    await traveler.sees(/1 \(100%\)/);
  });
  await admin.step('close the poll', async () => {
    await admin.open(`/groups/${id}`);
    await admin.tab('Polls');
    await admin.page.getByRole('button', { name: /close/i }).first().click();
    await admin.page.waitForTimeout(400);
    const confirm = admin.dialog.getByRole('button', { name: /close poll/i });
    if (await confirm.count()) await confirm.last().click();
    await settle(admin.page);
    const polls = await admin.api('GET', `/groups/${id}/polls`);
    if (!/"(closedAt":"|isClosed":true|status":"CLOSED)/.test(JSON.stringify(polls.data))) throw new Error('the poll is still open');
  });
  await admin.step('add and delete a planning note', async () => {
    await admin.tab('Planning');
    await admin.fill({ 'Note title': `Note ${stamp}`, 'Note details': 'Bring ihram' });
    await admin.answer('POST', /\/notes$/, () => admin.button('Save note').click());
    await admin.sees(`Note ${stamp}`);
    await admin.page.getByRole('button', { name: /delete/i }).first().click();
    await admin.answer('DELETE', /\/groups\/notes\//, () => admin.dialog.getByRole('button', { name: /delete/i }).last().click());
  });
  await admin.step('share and remove a document link', async () => {
    await admin.tab('Documents');
    await admin.fill({ 'Document name': `Guide ${stamp}`, 'Document link': 'https://example.com/guide.pdf' });
    await admin.answer('POST', /\/documents$/, () => admin.button('Add link').click());
    await admin.sees(`Guide ${stamp}`);
    await admin.page.getByRole('button', { name: /remove|delete/i }).first().click();
    await admin.answer('DELETE', /\/groups\/documents\//, () => admin.dialog.getByRole('button', { name: /remove|delete/i }).last().click());
  });
  await admin.step('report and resolve an incident', async () => {
    await admin.tab('Incidents');
    await admin.fill({ 'What happened': `Lost bag ${stamp}`, Severity: 'HIGH' });
    await admin.answer('POST', /\/incidents$/, () => admin.button('Report incident').click());
    await admin.sees(`Lost bag ${stamp}`);
    const status = admin.page.getByRole('combobox', { name: /status/i }).first();
    if (await status.count()) await admin.answer('PUT', /\/incidents\/[^/]+$/, () => status.selectOption('RESOLVED'));
    else {
      await admin.page.getByRole('button', { name: /resolve/i }).first().click();
      await admin.page.waitForTimeout(400);
      const confirm = admin.dialog.getByRole('button', { name: /resolve/i });
      if (await confirm.count()) {
        const note = admin.dialog.locator('textarea');
        if (await note.count()) await note.fill('Bag found at the hotel');
        await admin.answer('PUT', /\/incidents\/[^/]+$/, () => confirm.last().click());
      }
    }
  });
  await traveler.step('leave the group', async () => {
    await traveler.open(`/social/groups/${id}`);
    await traveler.page.getByRole('button', { name: /^Leave/ }).first().click();
    await traveler.answer('POST', /\/leave$/, () => traveler.dialog.getByRole('button', { name: /leave/i }).last().click());
  });
  await admin.step('a group with an incident report cannot be deleted, and can be closed', async () => {
    await admin.tab('Settings');
    await admin.button('Delete group').click();
    await admin.dialog.getByRole('button', { name: /delete/i }).last().click();
    await admin.sees(/Close it \(status Completed or Cancelled\)/);
    await admin.page.keyboard.press('Escape');
    await admin.fill({ Status: 'COMPLETED' });
    await admin.answer('PUT', /\/groups\/[^/]+$/, () => admin.button('Save changes').click());
  });
  await Promise.all([admin.close(), traveler.close()]);
};

// ─── Travelers and bookings ───────────────────────────────────────────────────
SECTIONS.bookings = async (section) => {
  const admin = await Person.signIn(section, ADMIN);
  const last = `Workflow${stamp}`;
  let pilgrim;
  let booking;
  await admin.step('add a traveler', async () => {
    await admin.open('/pilgrims');
    await admin.button('Add Pilgrim').click();
    await admin.fill({ 'First Name': 'Amina', 'Last Name': last, Phone: `+9665${stamp}`, 'Passport Number': `W${stamp}`, 'Passport Expiry': day(900), 'Date Of Birth': '1990-04-02' }, admin.dialog);
    pilgrim = await admin.answer('POST', /\/pilgrims$/, () => admin.button('Add pilgrim', admin.dialog).click());
  });
  if (!pilgrim?.id) return;
  await admin.step('edit a traveler and keep it after reload', async () => {
    await admin.open(`/pilgrims/${pilgrim.id}`);
    await admin.tab('Edit');
    await admin.fill({ Notes: `Needs a wheelchair ${stamp}` });
    await admin.answer('PUT', /\/pilgrims\/[^/]+$/, () => admin.button('Save pilgrim').click());
    await admin.open(`/pilgrims/${pilgrim.id}`);
    await admin.sees(`Needs a wheelchair ${stamp}`);
  });
  await admin.step('add a traveler document', async () => {
    await admin.tab('Documents');
    await admin.fill({ 'File name': `scan-${stamp}.pdf`, 'Public URL': 'https://example.com/scan.pdf' });
    await admin.answer('POST', /\/documents$/, () => admin.button('Add document').click());
    await admin.sees(`scan-${stamp}.pdf`);
  });
  await admin.step('create and edit a package', async () => {
    await admin.open('/packages');
    await admin.button('New package').click();
    await admin.fill({ Name: `Package ${stamp}`, 'Price Adult': 5000, 'Duration Days': 10, 'Maximum travellers': 30 }, admin.dialog);
    await admin.answer('POST', /\/packages$/, () => admin.button('Create package', admin.dialog).click());
    await admin.sees(`Package ${stamp}`);
    await admin.button(`Edit Package ${stamp}`).click();
    await admin.fill({ 'Price Adult': 5100 }, admin.dialog);
    await admin.answer('PUT', /\/packages\/[^/]+$/, () => admin.button('Save package', admin.dialog).click());
    await admin.open('/packages');
    await admin.sees(/5,100/);
  });
  await admin.step('create a booking from the form', async () => {
    await admin.open('/bookings');
    await admin.button('New booking').click();
    await admin.fill({ 'Package *': new RegExp(`Package ${stamp}|Ramadan VIP`), 'Lead pilgrim *': new RegExp(last), 'Travellers priced at the package rate *': 1, 'Deposit received (SAR)': 0, Status: 'CONFIRMED' }, admin.dialog);
    booking = await admin.answer('POST', /\/bookings$/, () => admin.button('Create booking', admin.dialog).click());
  });
  if (!booking?.id) return;
  await admin.open(`/bookings/${booking.id}`);
  await admin.step('attach and remove a second traveler', async () => {
    await admin.tab('Pilgrims');
    await admin.fill({ 'Pilgrim to attach': 1 });
    await admin.answer('POST', /\/bookings\/[^/]+\/pilgrims$/, () => admin.button('Add').click());
    await admin.page.getByRole('button', { name: /^Remove .* from the booking$/ }).last().click();
    await admin.answer('DELETE', /\/bookings\/[^/]+\/pilgrims\//, () => admin.dialog.getByRole('button', { name: /remove/i }).last().click());
  });
  await admin.step('assign the booking to a trip group', async () => {
    await admin.tab('Assignments');
    await admin.page.locator('select[aria-label="Group"]').or(admin.page.getByRole('combobox', { name: 'Group' })).first().selectOption({ index: 1 });
    await admin.answer('PUT', /\/assign-group$/, () => admin.button('Save').click());
  });
  await admin.step('save booking notes and dates', async () => {
    await admin.tab('Notes');
    await admin.fill({ Departure: day(60), Return: day(70), 'Internal notes': `Late arrival ${stamp}` });
    await admin.answer('PUT', /\/bookings\/[^/]+$/, () => admin.button('Save changes').click());
    await admin.open(`/bookings/${booking.id}`);
    await admin.tab('Notes');
    if ((await admin.page.getByLabel('Internal notes').inputValue()) !== `Late arrival ${stamp}`) throw new Error('notes were not kept');
  });
  await admin.step('generate an invoice from the booking', async () => {
    await admin.tab('Payment');
    await admin.page.getByRole('button', { name: /(generate|create).*invoice/i }).first().click();
    await admin.page.waitForTimeout(400);
    const confirm = admin.dialog.getByRole('button', { name: /generate|create/i });
    if (await confirm.count()) await confirm.last().click();
    await admin.page.getByRole('link', { name: /Open invoice/ }).or(admin.page.getByRole('heading', { name: /INV-/ })).first().waitFor();
  });
  await admin.step('move the booking to the next status', async () => {
    await admin.open(`/bookings/${booking.id}`);
    await admin.tab('Payment');
    await admin.fill({ 'Next status': 1 });
    await admin.answer('PUT', /\/bookings\/[^/]+\/status$/, async () => {
      await admin.button('Update status').click();
      await admin.page.waitForTimeout(400);
      const confirm = admin.dialog.getByRole('button', { name: /update|confirm|move/i });
      if (await confirm.count()) await confirm.last().click();
    });
  });
  await admin.step('cancel the booking', async () => {
    await admin.open(`/bookings/${booking.id}`);
    await admin.button('Cancel booking').click();
    const reason = admin.dialog.locator('textarea,input[type=text],input:not([type])').first();
    if (await reason.count()) await reason.fill('Workflow test cancellation');
    await admin.answer('POST', /\/bookings\/[^/]+\/cancel$/, () => admin.dialog.getByRole('button', { name: /cancel booking/i }).last().click());
    await admin.sees(/Cancelled/i);
  });
  await admin.step('export bookings and travelers', async () => {
    for (const url of ['/bookings', '/pilgrims']) {
      await admin.open(url);
      const file = admin.page.waitForEvent('download', { timeout: 10_000 });
      await admin.button('Export').click();
      const body = fs.readFileSync(await (await file).path(), 'utf8');
      if (body.split('\n').length < 2) throw new Error(`${url} export has no rows`);
    }
  });
  await admin.close();
};

// ─── Hotels ───────────────────────────────────────────────────────────────────
SECTIONS.hotels = async (section) => {
  const hotel = await Person.signIn(section, HOTEL);
  const name = `Workflow Hotel ${stamp}`;
  let id;
  await hotel.step('add a hotel', async () => {
    await hotel.open('/hotels');
    await hotel.button('Add hotel').click();
    await hotel.fill({ 'Hotel name *': name, 'Country code *': 'SA' }, hotel.dialog);
    id = (await hotel.answer('POST', /\/hotels$/, () => hotel.dialog.getByRole('button', { name: 'Add hotel' }).last().click())).id;
  });
  if (!id) return;
  await hotel.open(`/hotels/${id}`);
  const save = () => hotel.dialog.getByRole('button', { name: /^(add|save|create|update|contract)/i }).last().click();
  await hotel.step('add and edit a room type', async () => {
    await hotel.tab('Room types');
    await hotel.button('Add room type').click();
    await hotel.page.waitForTimeout(300);
    await hotel.fill({ Name: `Quad ${stamp}` }, hotel.dialog).catch(() => hotel.dialog.locator('input').first().fill(`Quad ${stamp}`));
    await hotel.answer('POST', /\/room-types$/, save);
    await hotel.button(`Edit Quad ${stamp}`).click();
    await hotel.page.waitForTimeout(300);
    await hotel.answer('PUT', /\/room-types\/[^/]+$/, save);
  });
  await hotel.step('add a room, change its status', async () => {
    await hotel.tab('Rooms');
    await hotel.button('Add room').click();
    await hotel.page.waitForTimeout(300);
    await hotel.fill({ 'Room number': '101' }, hotel.dialog);
    const type = hotel.dialog.locator('select').first();
    if (await type.count()) await type.selectOption({ label: `Quad ${stamp}` }).catch(() => {});
    await hotel.answer('POST', /\/rooms$/, save);
    await hotel.answer('PUT', /\/hotels\/rooms\/[^/]+$/, () => hotel.page.getByLabel('Status of room 101').selectOption('MAINTENANCE'));
    await hotel.answer('PUT', /\/hotels\/rooms\/[^/]+$/, () => hotel.page.getByLabel('Status of room 101').selectOption('AVAILABLE'));
  });
  await hotel.step('create an allotment', async () => {
    await hotel.tab('Allotments');
    await hotel.button('New allotment').click();
    await hotel.page.waitForTimeout(300);
    for (const select of await hotel.dialog.locator('select').all()) if (!(await select.inputValue())) await select.selectOption({ index: 1 }).catch(() => {});
    const dates = await hotel.dialog.locator('input[type=date]').all();
    for (let i = 0; i < dates.length; i += 1) await dates[i].fill(day(30 + i * 10));
    for (const n of await hotel.dialog.locator('input[type=number]').all()) if (!(await n.inputValue())) await n.fill('1');
    await hotel.answer('POST', /\/allotments$/, save);
  });
  await hotel.step('record a hotel booking and check the guest in and out', async () => {
    await hotel.open('/hotel-bookings');
    await hotel.button('New booking').click();
    await hotel.fill({ 'Hotel *': new RegExp(name), 'Guest name *': `Guest ${stamp}`, 'Check-in *': day(0), 'Check-out *': day(3), 'Guests *': 2, 'Amount (SAR)': 900, 'Record as': 'CONFIRMED' }, hotel.dialog);
    await settle(hotel.page);
    await hotel.fill({ 'Room type': 1 }, hotel.dialog);
    await hotel.dialog.getByLabel('Room', { exact: true }).selectOption({ index: 1 });
    await hotel.answer('POST', /\/hotels\/bookings$/, () => hotel.button('Record booking', hotel.dialog).click());
    await hotel.sees(`Guest ${stamp}`);
    for (const action of [/check.?in/i, /check.?out/i]) {
      const direct = hotel.page.locator('#workspace-main').getByRole('button', { name: action }).filter({ hasNotText: /^Checked/ }).first();
      if (!(await direct.count())) await hotel.page.getByRole('button', { name: new RegExp(`(open|view|details|manage).*Guest ${stamp}`, 'i') }).or(hotel.page.getByText(`Guest ${stamp}`)).first().click();
      await hotel.page.waitForTimeout(400);
      await hotel.answer('PUT', /\/hotels\/bookings\/[^/]+$/, async () => {
        const scope = (await hotel.dialog.count()) ? hotel.dialog : hotel.page.locator('#workspace-main');
        await scope.getByRole('button', { name: action }).filter({ hasNotText: /^Checked/ }).first().click();
        await hotel.page.waitForTimeout(400);
        const confirm = hotel.dialog.getByRole('button', { name: action });
        if (await confirm.count()) await confirm.last().click();
      });
    }
  });
  await hotel.close();
};

// ─── Transport ────────────────────────────────────────────────────────────────
SECTIONS.transport = async (section) => {
  const t = await Person.signIn(section, TRANSPORT);
  const plate = `W${stamp.slice(-6)}`;
  let vehicle;
  let driver;
  const editAndSave = async (kind, id, label, value) => {
    await t.open(`/transport/${kind}/${id}`);
    await t.button('Edit').click();
    await t.page.waitForTimeout(300);
    await t.fill({ [label]: value }, (await t.dialog.count()) ? t.dialog : t.page);
    await t.answer('PUT', new RegExp(`/transport/${kind}/[^/]+$`), () => t.page.getByRole('button', { name: /^Save/ }).last().click());
  };
  await t.step('add and edit a vehicle', async () => {
    await t.open('/transport/vehicles');
    await t.button('Add vehicle').click();
    await t.dialog.getByLabel(/plate/i).first().fill(plate);
    await t.dialog.getByLabel(/capacity|seats/i).first().fill('40');
    vehicle = await t.answer('POST', /\/transport\/vehicles$/, () => t.dialog.getByRole('button', { name: 'Add vehicle' }).click());
    await editAndSave('vehicles', vehicle.id, 'Notes', `Serviced ${stamp}`);
  });
  await t.step('add and edit a driver', async () => {
    await t.open('/transport/drivers');
    await t.button('Add driver').click();
    await t.fill({ 'First name *': 'Omar', 'Last name *': `Driver${stamp}`, 'Phone *': `+9665${stamp}`, 'Licence number': `L${stamp}`, 'Licence expiry': day(400) }, t.dialog);
    driver = await t.answer('POST', /\/transport\/drivers$/, () => t.button('Add driver', t.dialog).click());
    await editAndSave('drivers', driver.id, 'Languages', 'Arabic, Urdu');
  });
  if (!vehicle?.id || !driver?.id) return;
  await t.step('assign and unassign a driver to the vehicle', async () => {
    await t.open(`/transport/vehicles/${vehicle.id}`);
    await t.tab('Drivers');
    const pick = t.page.locator('#workspace-main select').first();
    await pick.selectOption(driver.id);
    await t.answer('POST', /\/vehicles\/[^/]+\/drivers$/, () => t.page.getByRole('button', { name: /^(Assign|Add|Link)/ }).first().click());
    await t.page.getByRole('button', { name: /^(Remove|Unassign|Unlink)/ }).first().click();
    await t.page.waitForTimeout(300);
    const confirm = t.dialog.getByRole('button', { name: /remove|unassign|unlink/i });
    if (await confirm.count()) await t.answer('DELETE', /\/vehicles\/[^/]+\/drivers\//, () => confirm.last().click());
  });
  await t.step('add, edit and archive a route', async () => {
    await t.open('/transport/routes');
    await t.button('Add route').click();
    await t.fill({ 'Route name *': `Route ${stamp}`, 'From *': 'Jeddah', 'To *': 'Makkah', Status: 'ACTIVE' }, t.dialog);
    const route = await t.answer('POST', /\/transport\/routes$/, () => t.button('Add route', t.dialog).click());
    await editAndSave('routes', route.id, 'Notes', `Checked ${stamp}`);
    await t.button('Archive').click();
    await t.answer('DELETE', /\/transport\/routes\//, () => t.dialog.getByRole('button', { name: /archive/i }).last().click());
  });
  await t.step('schedule a trip, move it through its statuses', async () => {
    await t.open('/transport/assignments');
    await t.button('New trip').click();
    await t.fill({ 'Vehicle *': new RegExp(plate), Driver: new RegExp(`Driver${stamp}`), 'Pickup date & time *': `${day(2)}T09:00`, 'Passengers *': 12, 'Customer name': `Trip ${stamp}`, 'Pickup location': 'Jeddah airport', 'Drop-off location': 'Makkah', 'Record as': 'SCHEDULED' }, t.dialog);
    await t.answer('POST', /\/transport\/assignments$/, () => t.button('Schedule trip', t.dialog).click());
    await t.sees(`Trip ${stamp}`);
    await t.page.getByRole('button', { name: /^Confirm/ }).filter({ hasNotText: 'Confirmed' }).first().click();
    await t.page.waitForTimeout(300);
    const confirm = t.dialog.getByRole('button', { name: /confirm/i });
    if (await confirm.count()) await confirm.last().click();
    await settle(t.page);
    const list = await t.api('GET', '/transport/assignments?limit=50');
    const trip = (list.data?.items ?? list.data ?? []).find((a) => a.customerName === `Trip ${stamp}`);
    if (trip?.status !== 'CONFIRMED') throw new Error(`trip status is ${trip?.status}`);
  });
  await t.step('cancel the trip', async () => {
    await t.page.getByRole('button', { name: /^Cancel/ }).filter({ hasNotText: 'Cancelled' }).first().click();
    const reason = t.dialog.locator('textarea,input').first();
    if (await reason.count()) await reason.fill('Workflow test');
    await t.answer('POST', /\/assignments\/[^/]+\/cancel$/, () => t.dialog.getByRole('button', { name: /cancel trip|cancel the trip|yes/i }).last().click());
  });
  await t.step('archive the driver and the vehicle', async () => {
    for (const [kind, id] of [['drivers', driver.id], ['vehicles', vehicle.id]]) {
      await t.open(`/transport/${kind}/${id}`);
      await t.button('Archive').click();
      await t.answer('DELETE', new RegExp(`/transport/${kind}/`), () => t.dialog.getByRole('button', { name: /archive/i }).last().click());
    }
  });
  await t.close();
};

// ─── Visa applications and service tickets ────────────────────────────────────
SECTIONS.visa = async (section) => {
  const v = await Person.signIn(section, ADMIN);
  const applicant = `Applicant ${stamp}`;
  const press = async (method, url, name) => {
    await v.button(name).click();
    await v.page.waitForTimeout(400);
    if (await v.dialog.count()) {
      for (const field of await v.dialog.locator('input,textarea').all()) {
        if (!(await field.isDisabled()) && !(await field.inputValue())) await field.fill((await field.getAttribute('type')) === 'date' ? day(90) : `Workflow ${stamp}`).catch(() => {});
      }
      return v.answer(method, url, () => v.dialog.getByRole('button').filter({ hasNotText: /^(Cancel|Back|Close|Keep.*)?$/ }).last().click());
    }
    return null;
  };
  const visas = {};
  await v.step('create two visa applications', async () => {
    for (const key of ['approve', 'reject']) {
      await v.open('/compliance');
      await v.button('New application').click();
      await v.fill({ 'Applicant name *': `${applicant} ${key}`, 'Passport number': `V${stamp}`, 'Visa type': 'UMRAH', Nationality: 'PK' }, v.dialog);
      visas[key] = (await v.answer('POST', /\/compliance\/visas$/, () => v.button('Create application', v.dialog).click())).id;
    }
  });
  for (const key of ['approve', 'reject']) {
    if (!visas[key]) return;
    await v.step(`${key}: add a document, upload its file and verify it`, async () => {
      await v.open(`/compliance/${visas[key]}`);
      await v.tab('Documents');
      await v.fill({ 'Document name *': `Passport ${stamp}` });
      await v.answer('POST', /\/documents$/, () => v.button('Add document').click());
      const chooser = v.page.waitForEvent('filechooser');
      await v.button(new RegExp(`^Upload file for Passport ${stamp}`)).click();
      const uploaded = v.page.waitForResponse((r) => r.request().method() === 'POST' && /\/compliance\/visas\/.*\/(upload|versions?|file)/.test(r.url()), { timeout: 15_000 });
      await (await chooser).setFiles({ name: 'passport.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
      const answer = await uploaded;
      if (answer.status() >= 300) throw new Error(`upload answered ${answer.status()}`);
      await settle(v.page);
      await v.answer('PUT', /\/verify$/, async () => {
        await v.button(new RegExp(`^Verify Passport ${stamp}`)).click();
        await v.page.waitForTimeout(400);
        const ok = v.dialog.getByRole('button', { name: /verify/i });
        if (await ok.count()) await ok.last().click();
      });
    });
    await v.step(`${key}: submit the application`, async () => {
      await v.open(`/compliance/${visas[key]}`);
      await press('PUT', /\/submit$/, /^Submit/);
      const now = await v.api('GET', `/compliance/visas/${visas[key]}`);
      if (now.data?.status !== 'SUBMITTED') throw new Error(`status is ${now.data?.status}`);
    });
    await v.step(`${key}: record the decision`, async () => {
      await v.open(`/compliance/${visas[key]}`);
      await press('PUT', new RegExp(`/${key}$`), key === 'approve' ? /approve/i : /reject/i);
      const now = await v.api('GET', `/compliance/visas/${visas[key]}`);
      if (now.data?.status !== (key === 'approve' ? 'APPROVED' : 'REJECTED')) throw new Error(`status is ${now.data?.status}`);
    });
  }
  let ticket;
  await v.step('open a service ticket', async () => {
    await v.open('/visa-requests');
    await v.button('New request').click();
    await v.fill({ 'Subject *': `Ticket ${stamp}`, Description: 'Name is misspelled', Priority: 'HIGH', 'Requester name': 'Bilal' }, v.dialog);
    ticket = await v.answer('POST', /\/visa-requests$/, () => v.button('Create request', v.dialog).click());
  });
  if (ticket?.id) {
    await v.open(`/visa-requests/${ticket.id}`);
    await v.step('add a note to the ticket', async () => {
      await v.page.locator('#workspace-main textarea').last().fill(`Called the applicant ${stamp}`);
      await v.answer('POST', /\/notes$/, () => v.page.getByRole('button', { name: /(add|save|post|send).*(note|reply)|^(add|send)$/i }).last().click());
      await v.sees(`Called the applicant ${stamp}`);
    });
    for (const [label, name, url] of [['escalate', /^Escalate/, /\/escalate$/], ['resolve', /^(Resolve|Mark resolved)/, /\/resolve$/], ['close', /^Close( ticket| request)?$/, /\/close$/], ['reopen', /^Reopen/, /\/reopen$/]]) {
      await v.step(`${label} the ticket`, async () => {
        const reply = v.page.waitForResponse((r) => r.request().method() === 'PUT' && url.test(r.url()), { timeout: 10_000 });
        reply.catch(() => {});
        await press('PUT', url, name);
        const answer = await reply;
        if (answer.status() >= 300) throw new Error(`answered ${answer.status()}`);
        await settle(v.page);
      });
    }
  }
  await v.close();
};

// ─── Marketplace ──────────────────────────────────────────────────────────────
SECTIONS.marketplace = async (section) => {
  const [seller, buyer] = await Promise.all([Person.signIn(section, HOTEL), Person.signIn(section, TRAVELER)]);
  const title = `Workflow room ${stamp}`;
  let id;
  await seller.step('create and publish a listing with a photo', async () => {
    await seller.open('/marketplace?tab=mine');
    await seller.button('New listing').click();
    await seller.fill({ 'Title *': title, 'Price (SAR)': 400, Pricing: 'PER_PERSON', City: 'Makkah', 'Capacity (largest party)': 4, Description: 'Two beds near the Haram' }, seller.dialog);
    const uploaded = seller.page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/uploads'), { timeout: 15_000 });
    await seller.dialog.locator('input[type=file]').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    if ((await uploaded).status() >= 300) throw new Error(`photo upload answered ${(await uploaded).status()}`);
    await settle(seller.page);
    id = (await seller.answer('POST', /\/marketplace\/listings$/, () => seller.button('Publish now', seller.dialog).click())).id;
  });
  if (!id) return;
  await buyer.step('find the listing by search and see its photo', async () => {
    await buyer.open('/marketplace');
    await buyer.fill({ 'Search listings': title });
    await buyer.page.waitForTimeout(600);
    await settle(buyer.page);
    await buyer.page.getByRole('link', { name: new RegExp(title) }).first().click();
    await buyer.page.waitForURL(new RegExp(id));
    await settle(buyer.page);
    const shown = await buyer.page.evaluate(() => [...document.querySelectorAll('#workspace-main img')].some((i) => i.complete && i.naturalWidth > 0));
    if (!shown) throw new Error('the listing photo does not load');
  });
  await buyer.step('send an inquiry', async () => {
    await buyer.button('Send inquiry').click();
    await buyer.dialog.locator('textarea').first().fill(`Is breakfast included? ${stamp}`);
    await buyer.answer('POST', /\/inquiries$/, () => buyer.dialog.getByRole('button', { name: /send inquiry/i }).click());
    await buyer.sees('The seller has not replied yet.');
  });
  await seller.step('answer the inquiry', async () => {
    await seller.open(`/marketplace/${id}`);
    await seller.tab(/^Inquiries/);
    await seller.button('Reply').click();
    await seller.page.getByPlaceholder('Reply…').fill(`Yes, breakfast is included ${stamp}`);
    await seller.answer('PUT', /\/marketplace\/inquiries\//, () => seller.button('Send').click());
  });
  await buyer.step('read the reply on the listing and in notifications', async () => {
    await buyer.open('/notifications');
    await buyer.sees(`Yes, breakfast is included ${stamp}`);
    await buyer.open(`/marketplace/${id}`);
    await buyer.sees(`Yes, breakfast is included ${stamp}`);
  });
  await buyer.step('request a booking', async () => {
    await buyer.button('Request booking').click();
    const dates = await buyer.dialog.locator('input[type=date]').all();
    for (let i = 0; i < dates.length; i += 1) await dates[i].fill(day(20 + i * 2));
    for (const field of await buyer.dialog.locator('input:not([type=date])').all()) if (!(await field.inputValue())) await field.fill((await field.getAttribute('type')) === 'email' ? TRAVELER : '2');
    await buyer.answer('POST', /\/marketplace\/listings\/[^/]+\/bookings$/, () => buyer.dialog.getByRole('button', { name: /book|request|send/i }).last().click());
    await buyer.open('/my-bookings');
    await buyer.sees(title);
  });
  await seller.step('confirm the booking', async () => {
    await seller.open(`/marketplace/${id}`);
    await seller.tab(/^Bookings/);
    const select = seller.page.locator('#workspace-main table select').first();
    if (await select.count()) await seller.answer('PUT', /\/marketplace\/bookings\//, () => select.selectOption('CONFIRMED'));
    else await seller.answer('PUT', /\/marketplace\/bookings\//, () => seller.page.locator('#workspace-main table').getByRole('button', { name: /confirm/i }).first().click());
    await buyer.open('/my-bookings');
    await buyer.sees(/Confirmed/i);
  });
  await seller.step('edit the listing', async () => {
    await seller.open(`/marketplace/${id}`);
    await seller.tab(/^Edit/);
    await seller.fill({ City: 'Madinah' });
    await seller.answer('PUT', /\/marketplace\/listings\/[^/]+$/, () => seller.page.getByRole('button', { name: /^Save/ }).first().click());
  });
  await seller.step('unpublishing hides it from buyers; publishing brings it back', async () => {
    await seller.answer('PUT', /\/marketplace\/listings\/[^/]+$/, () => seller.button('Unpublish').click());
    await buyer.open(`/marketplace/${id}`);
    await buyer.sees('This listing is not available.');
    await seller.answer('PUT', /\/marketplace\/listings\/[^/]+$/, () => seller.button('Publish').click());
  });
  let request;
  await buyer.step('post a request for a hotel room', async () => {
    await buyer.open('/requests');
    await buyer.button('New request').click();
    await buyer.button('Hotel room', buyer.dialog).click();
    await buyer.fill({ 'Title *': `Need a room ${stamp}`, City: 'Makkah', Travelers: 2, 'Budget max (SAR)': 900 }, buyer.dialog);
    request = await buyer.answer('POST', /\/marketplace\/requests$/, () => buyer.button('Post request', buyer.dialog).click());
  });
  if (request?.id) {
    await seller.step('offer on the request', async () => {
      await seller.open(`/requests/${request.id}`);
      const start = seller.page.getByRole('button', { name: /(send|make|submit).*offer/i }).first();
      await start.click();
      await seller.page.waitForTimeout(400);
      const scope = (await seller.dialog.count()) ? seller.dialog : seller.page.locator('#workspace-main');
      for (const field of await scope.locator('input:not([type=file]),textarea').all()) {
        if (await field.inputValue()) continue;
        const kind = `${await field.getAttribute('type')} ${await field.getAttribute('aria-label')} ${await field.evaluate((e) => e.labels?.[0]?.innerText ?? '')}`;
        await field.fill(/date|valid until/i.test(kind) ? day(15) : /price|amount|number/i.test(kind) ? '700' : `Offer ${stamp}`).catch(() => {});
      }
      await seller.answer('POST', /\/offers$/, () => scope.getByRole('button', { name: /(send|submit).*offer/i }).last().click());
    });
    await buyer.step('accept the offer', async () => {
      await buyer.open(`/requests/${request.id}`);
      await buyer.page.getByRole('button', { name: /^Accept/ }).first().click();
      await buyer.page.waitForTimeout(400);
      const confirm = buyer.dialog.getByRole('button', { name: /accept/i });
      if (await confirm.count()) await confirm.last().click();
      await settle(buyer.page);
      const now = await buyer.api('GET', `/marketplace/requests/${request.id}`);
      if (!/ACCEPTED/.test(JSON.stringify(now.data))) throw new Error('no accepted offer on the request');
    });
  }
  await seller.step('archive the listing', async () => {
    await seller.open('/marketplace?tab=mine');
    await seller.fill({ 'Search my listings': title });
    await seller.page.waitForTimeout(600);
    await settle(seller.page);
    await seller.button('Archive').click();
    await seller.answer('DELETE', /\/marketplace\/listings\//, () => seller.dialog.getByRole('button', { name: /archive/i }).last().click());
  });
  await Promise.all([seller.close(), buyer.close()]);
};

// ─── Finance ──────────────────────────────────────────────────────────────────
SECTIONS.finance = async (section) => {
  const f = await Person.signIn(section, FINANCE);
  let plan;
  await f.step('create a budget plan, change its status and cancel it', async () => {
    await f.open('/budget-plans');
    await f.button('New budget plan').click();
    await f.fill({ 'Client name *': `Client ${stamp}`, Destination: 'Makkah', 'Number of travelers': 4, 'Total budget': 20000 }, f.dialog);
    plan = await f.answer('POST', /\/budget-plans$/, () => f.button('Create plan', f.dialog).click());
    await f.sees(`Client ${stamp}`);
    const row = f.page.getByLabel(`Status of ${plan.planRef}`);
    await f.answer('PUT', /\/budget-plans\/[^/]+$/, () => row.selectOption('PROPOSED'));
    await f.button(`Cancel plan ${plan.planRef}`).click();
    await f.answer('DELETE', /\/budget-plans\/[^/]+$/, () => f.button('Cancel plan', f.dialog).click());
    await f.sees(/CANCELLED/);
  });
  let invoice;
  await f.step('create a draft invoice, edit it, issue it and void it', async () => {
    await f.open('/finance');
    await f.button('New invoice').click();
    await f.fill({ 'Customer name': `Payer ${stamp}`, Subtotal: 500, Tax: 0 }, f.dialog);
    invoice = await f.answer('POST', /\/finance\/invoices$/, () => f.dialog.getByRole('button', { name: /create|save/i }).last().click());
    await f.open(`/finance/invoices/${invoice.id}`);
    const edit = f.page.getByRole('tab', { name: /edit/i }).or(f.page.getByRole('button', { name: /^Edit/ })).first();
    await edit.click();
    await f.page.waitForTimeout(400);
    const scope = (await f.dialog.count()) ? f.dialog : f.page.locator('#workspace-main');
    await f.fill({ Notes: `Workflow ${stamp}` }, scope);
    await f.answer('PUT', /\/finance\/invoices\/[^/]+$/, () => scope.getByRole('button', { name: /^Save/ }).last().click());
    await f.open(`/finance/invoices/${invoice.id}`);
    await f.page.getByRole('button', { name: /^Issue/ }).first().click();
    await f.page.waitForTimeout(400);
    const issue = f.dialog.getByRole('button', { name: /issue/i });
    if (await issue.count()) await issue.last().click();
    await settle(f.page);
    await f.page.getByRole('button', { name: /^Void/ }).first().click();
    const reason = f.dialog.locator('textarea,input').first();
    if (await reason.count()) await reason.fill('Workflow test');
    await f.answer('PUT', /\/void$/, () => f.dialog.getByRole('button', { name: /void/i }).last().click());
  });
  await f.close();
};

// ─── Platform administration, sign-up and account ─────────────────────────────
SECTIONS.admin = async (section) => {
  const root = await Person.signIn(section, SUPER);
  const email = `workflow+${stamp}@example.com`;
  const password = `Workflow-${stamp}-Aa1!`;
  const visitor = new Person(section, 'visitor');
  visitor.context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  visitor.page = await visitor.context.newPage();
  visitor.page.setDefaultTimeout(8_000);
  await visitor.step('send the contact form', async () => {
    await visitor.open('/contact');
    await visitor.fill({ 'Full name': `Visitor ${stamp}`, 'Email address': email, Subject: 'Question', Message: `Do you cover Jeddah? ${stamp}` });
    await visitor.answer('POST', /\/inquiries$/, () => visitor.button('Send message').click());
  });
  await root.step('see the contact message and change its status', async () => {
    await root.open('/admin-inquiries');
    await root.sees(`Visitor ${stamp}`);
    const select = root.page.locator('#workspace-main select').first();
    if (await select.count()) await root.answer('PATCH', /\/inquiries\/[^/]+\/status$/, () => select.selectOption({ index: 1 }));
    else await root.answer('PATCH', /\/inquiries\/[^/]+\/status$/, () => root.page.locator('#workspace-main').getByRole('button', { name: /mark|contacted|resolve|close|review/i }).first().click());
  });
  let registered;
  await visitor.step('sign up as a traveler', async () => {
    await visitor.open('/signup');
    await visitor.button('Traveler / Pilgrim').click();
    await visitor.page.fill('#signup-firstName', 'Work');
    await visitor.page.fill('#signup-lastName', `Flow${stamp}`);
    await visitor.page.fill('#signup-email', email);
    for (const field of await visitor.page.locator('form input[type=password]').all()) await field.fill(password);
    for (const box of await visitor.page.locator('form input[type=checkbox]').all()) await box.check();
    registered = await visitor.answer('POST', /\/auth\/register$/, () => visitor.page.locator('form button[type=submit]').first().click());
  });
  if (registered) {
    const find = async () => {
      await root.open('/admin-users');
      await root.page.getByLabel('Search').fill(email);
      await root.page.waitForTimeout(700);
      await settle(root.page);
    };
    await root.step('activate, lock and unlock a user', async () => {
      await find();
      const status = root.page.getByLabel(`Status for Work Flow${stamp}`);
      const set = async (value) => {
        await status.selectOption(value);
        await root.page.waitForTimeout(400);
        if (await root.dialog.count()) {
          const reason = root.dialog.locator('textarea,input').first();
          if (await reason.count()) await reason.fill('Workflow test');
          await root.dialog.getByRole('button').last().click();
        }
        await settle(root.page);
        const list = await root.api('GET', `/admin/users?search=${encodeURIComponent(email)}`);
        const user = (list.data?.items ?? list.data ?? [])[0];
        if (user?.status !== value) throw new Error(`status is ${user?.status}, expected ${value}`);
      };
      await set('LOCKED');
      await find();
      await set('ACTIVE');
    });
    await root.step('grant and revoke a role', async () => {
      await find();
      const act = async (method, url, start) => {
        const reply = root.page.waitForResponse((r) => r.request().method() === method && url.test(r.url()), { timeout: 10_000 });
        reply.catch(() => {});
        await start();
        await root.page.waitForTimeout(400);
        if (await root.dialog.count()) await root.dialog.getByRole('button').last().click();
        if ((await reply).status() >= 300) throw new Error(`${method} answered ${(await reply).status()}: ${await (await reply).text()}`);
        await settle(root.page);
      };
      const grant = root.page.getByLabel(`Grant a role to Work Flow${stamp}`);
      const option = await grant.locator('option').filter({ hasText: 'FINANCE_MANAGER' }).first().getAttribute('value');
      await act('POST', /\/roles$/, () => grant.selectOption(option));
      await act('DELETE', /\/roles\//, () => root.button(new RegExp(`^Revoke FINANCE_MANAGER from Work`)).click());
    });
    await root.step('force a user to sign out', async () => {
      await find();
      await root.button('Force logout').click();
      await root.page.waitForTimeout(400);
      if (await root.dialog.count()) await root.answer('POST', /\/force-logout$/, () => root.dialog.getByRole('button').last().click());
    });
    const own = await root.step('new user signs in', () => Person.signIn(section, email, password));
    if (own?.page) {
      const next = `${password}-2`;
      await own.step('save language and time zone preferences', async () => {
        await own.open('/settings');
        await own.page.selectOption('#pref-locale', 'ar');
        await own.page.selectOption('#pref-timezone', 'Asia/Qatar');
        await own.answer('PUT', /\/preferences$|\/users\/me/, () => own.page.locator('form').filter({ has: own.page.locator('#pref-locale') }).locator('button[type=submit]').click());
        await own.open('/settings');
        if ((await own.page.inputValue('#pref-timezone')) !== 'Asia/Qatar') throw new Error('the time zone was not kept');
      });
      await own.step('change the password and sign in with it', async () => {
        await own.open('/settings');
        await own.page.fill('#current-password', password);
        await own.page.fill('#new-password', next);
        await own.page.fill('#confirm-password', next);
        await own.answer('POST', /\/auth\/change-password$/, () => own.button('Change password').click());
        await (await Person.signIn(section, email, next)).close();
      });
      await own.step('delete the account; signing in is refused afterwards', async () => {
        await own.close();
        const again = await Person.signIn(section, email, next);
        await again.open('/settings');
        await again.button('Delete account').click();
        await again.page.waitForTimeout(400);
        for (const field of await again.dialog.locator('input').all()) {
          const type = await field.getAttribute('type');
          if (type === 'checkbox') await field.check();
          else await field.fill(type === 'password' ? next : 'DELETE');
        }
        await again.answer('DELETE', /\/(users\/me|auth\/account|account)/, () => again.dialog.getByRole('button', { name: /delete/i }).last().click()).catch(async (e) => {
          if (!/Timeout/.test(e.message)) throw e;
        });
        await again.close();
        const refused = await Person.signIn(section, email, next).then(() => false, () => true);
        if (!refused) throw new Error('the deleted account can still sign in');
      });
    }
  }
  await root.step('suspend an organization and activate it again', async () => {
    const name = 'Nusuk Visa Partners B (demo)';
    await root.open('/admin-tenants');
    const start = await root.button(new RegExp(`^Lift suspension of ${name.replace(/[()]/g, '\\$&')}`)).count();
    const order = [['Suspend', 'SUSPENDED'], ['Lift suspension of', 'ACTIVE']];
    if (start) order.unshift(order[1]);
    for (const [verb, want] of order) {
      await root.open('/admin-tenants');
      await root.button(new RegExp(`^(${verb}) ${name.replace(/[()]/g, '\\$&')}`)).click();
      await root.page.waitForTimeout(400);
      const reason = root.dialog.locator('textarea,input').first();
      if (await reason.count()) await reason.fill('Workflow test');
      await root.answer('PUT', /\/admin\/tenants\/[^/]+\/status$/, () => root.dialog.getByRole('button').last().click());
      const list = await root.api('GET', '/admin/tenants?search=Nusuk');
      const found = (list.data?.items ?? list.data ?? [])[0];
      if (found?.status !== want) throw new Error(`organization is ${found?.status}, expected ${want}`);
    }
  });
  await root.step('take a listing down and approve it again', async () => {
    await root.open('/admin-listings');
    await root.button(/^Take down/).click();
    await root.page.waitForTimeout(400);
    const reason = root.dialog.locator('textarea,input').first();
    if (await reason.count()) await reason.fill('Workflow test');
    await root.answer('PUT', /\/take-down$/, () => root.dialog.getByRole('button', { name: /take down/i }).last().click());
    await root.button('TAKEN DOWN').click();
    await settle(root.page);
    await root.button(/^(Approve|Restore|Reinstate)/).click();
    await root.page.waitForTimeout(400);
    if (await root.dialog.count()) await root.answer('PUT', /\/approve$/, () => root.dialog.getByRole('button').last().click());
  });
  await Promise.all([root.close(), visitor.context.close()]);
};

// ─── A traveler registers an organization and gets it verified ────────────────
SECTIONS.onboarding = async (section) => {
  const root = await Person.signIn(section, SUPER);
  const email = `founder+${stamp}@example.com`;
  const password = `Founder-${stamp}-Aa1!`;
  const org = `Workflow Travel ${stamp}`;
  const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF') });
  const log = process.env.API_LOG ?? '';
  const visitor = new Person(section, 'founder');
  visitor.context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  visitor.page = await visitor.context.newPage();
  visitor.page.setDefaultTimeout(8_000);
  await visitor.step('subscribe to the newsletter', async () => {
    await visitor.open('/');
    const field = visitor.page.locator('footer input[type=email]');
    await field.fill(email);
    await visitor.answer('POST', /\/inquiries$/, () => visitor.button('Subscribe').click());
  });
  await visitor.step('apply as a partner', async () => {
    await visitor.open('/partners');
    for (const field of await visitor.page.locator('#public-main form input:not([type=checkbox]), #public-main form textarea, main form input:not([type=checkbox]), main form textarea').all()) {
      const type = await field.getAttribute('type');
      await field.fill(type === 'email' ? email : type === 'tel' ? '+966501234567' : type === 'url' ? 'https://example.com' : `Partner ${stamp}`);
    }
    await visitor.answer('POST', /\/inquiries$/, () => visitor.page.locator('main form button[type=submit]').first().click());
  });
  await visitor.step('sign up and confirm the email address', async () => {
    const start = log ? fs.statSync(log).size : 0;
    await visitor.open('/signup');
    await visitor.button('Traveler / Pilgrim').click();
    await visitor.page.fill('#signup-firstName', 'Fatima');
    await visitor.page.fill('#signup-lastName', `Founder${stamp}`);
    await visitor.page.fill('#signup-email', email);
    for (const field of await visitor.page.locator('form input[type=password]').all()) await field.fill(password);
    for (const box of await visitor.page.locator('form input[type=checkbox]').all()) await box.check();
    await visitor.answer('POST', /\/auth\/register$/, () => visitor.page.locator('form button[type=submit]').first().click());
    if (!log) throw new Error('set API_LOG to the API log so the emailed link can be read');
    let link;
    for (let i = 0; i < 20 && !link; i += 1) {
      await visitor.page.waitForTimeout(250);
      link = fs.readFileSync(log).subarray(start).toString('utf8').match(/https?:\/\/[^\s"']*verify-email[^\s"']*/)?.[0];
    }
    if (!link) throw new Error('no verification link in the API log');
    await visitor.page.goto(link);
    await settle(visitor.page);
    const confirm = visitor.page.getByRole('button', { name: /confirm|verify/i });
    if (await confirm.count()) await confirm.first().click();
    await settle(visitor.page);
  });
  await visitor.context.close();
  const founder = await Person.signIn(section, email, password);
  await founder.step('register the organization', async () => {
    await founder.open('/onboarding');
    await founder.page.selectOption('#org-country', 'SA');
    await founder.page.fill('#org-name', org);
    await founder.page.locator('form input[type=checkbox]').check();
    await founder.answer('POST', /\/onboarding\/organization$/, () => founder.page.locator('#workspace-main form button[type=submit]').click());
    await founder.sees('Submit verification documents');
  });
  const submit = async (file) => {
    await founder.open('/onboarding');
    await founder.page.locator('#workspace-main input[type=file]').setInputFiles(pdf(file));
    await founder.page.getByLabel('Documents to submit').getByText(file).waitFor();
    await settle(founder.page);
    await founder.answer('POST', /\/tenants\/me\/kyc$/, () => founder.page.locator('#workspace-main').getByRole('button', { name: /submit/i }).last().click());
  };
  const decide = async (button, method, url) => {
    await root.open('/admin-kyc');
    const card = root.page.locator('li').filter({ hasText: org }).filter({ has: root.page.getByRole('button', { name: button, exact: true }) }).first();
    await card.getByRole('button', { name: button, exact: true }).click();
    const reason = root.dialog.locator('textarea,input').first();
    if (await reason.count()) await reason.fill(`The scan is unreadable ${stamp}`);
    await root.answer(method, url, () => root.dialog.getByRole('button').filter({ hasText: /send back|approve/i }).last().click());
  };
  await founder.step('submit verification documents', () => submit('licence.pdf'));
  await root.step('open the document and send the organization back', async () => {
    await root.open('/admin-kyc');
    const minted = root.page.waitForResponse((r) => /\/documents\//.test(r.url()), { timeout: 10_000 });
    await root.page.locator('li').filter({ hasText: org }).getByRole('button', { name: /^Open licence\.pdf/ }).first().click();
    if ((await minted).status() >= 300) throw new Error(`document answered ${(await minted).status()}`);
    await decide('Reject', 'PUT', /\/reject$/);
  });
  await founder.step('read the reason and submit corrected documents', async () => {
    await founder.open('/onboarding');
    await founder.sees(`The scan is unreadable ${stamp}`);
    await submit('licence-corrected.pdf');
  });
  await root.step('approve the organization', () => decide('Approve', 'PUT', /\/approve$/));
  await founder.step('the workspace opens and works', async () => {
    const again = await Person.signIn(section, email, password);
    await again.open('/packages');
    await again.button('New package').waitFor();
    await again.close();
  });
  await Promise.all([root.close(), founder.close()]);
};

// ─── Runner ───────────────────────────────────────────────────────────────────
async function main() {
  if (!PASSWORD) throw new Error('CRAWL_PASSWORD is required');
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((w) => !SECTIONS[w]);
  if (unknown.length) throw new Error(`Unknown section ${unknown.join(', ')}. Known: ${Object.keys(SECTIONS).join(', ')}`);
  browser = await loadPlaywright().chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    for (const name of wanted.length ? wanted : Object.keys(SECTIONS)) {
      await SECTIONS[name](name).catch((e) => record(name, 'section stopped early', 'FAIL', String(e.message).split('\n')[0]));
    }
  } finally {
    await browser.close();
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `workflows-${wanted.join('-') || 'all'}.json`), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} steps passed. Report: ${OUT}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
