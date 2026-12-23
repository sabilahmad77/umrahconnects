#!/usr/bin/env node
/**
 * Journeys that pass between people, or between the site and an outside service, each followed to its end:
 *
 *   google     sign-up and sign-in with Google (local stand-in), and a first password for that account
 *   request    a traveler's request → a hotel's offer → acceptance → booking → payment, seen by both sides
 *   messages   two people write to each other
 *   safety     report a message, block and unblock, and the platform handles the report
 *   deletion   a person deletes their account: wrong password, other devices, no way back in
 *
 * Single actions on every screen are in workflows.mjs; sessions, roles, email, password reset, and booking to
 * invoice, payment and refund are in journeys.mjs. Every run makes its own accounts, so it can be repeated on
 * the same database. It reads emailed links from the mail stand-in
 * (platform/api/test/support/smtp-stub.mjs).
 *
 * Easiest: `pnpm --filter @umrah-connects/web test:browser`, which prepares everything (browser-tests.mjs).
 * On a stack that is already running, with the same environment as journeys.mjs:
 *
 *   CRAWL_PASSWORD=<demo password> API_LOG=<mail file> node scripts/handoffs.mjs [groups]
 */
import { randomBytes } from 'node:crypto';
import {
  BASE, API_LOG, PASSWORD, check, note, shot, newSession, calls, settle, signIn, api, open, path_, text,
  hasText, logSize, mailedLink, runSections,
} from './lib/browser.mjs';

const RUN_ID = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const NEW_PASSWORD = `Browser-${randomBytes(6).toString('hex')}-Aa1!`;
const SUPER = 'superadmin@umrahconnect.dev';
const HOTEL = 'hotel@makkahgrand.dev';

const toast = (page, re, timeout = 20_000) =>
  page.locator('[data-sonner-toast]').filter({ hasText: re }).first().waitFor({ timeout }).then(() => true, () => false);
const alertText = (page) => page.locator('[role="alert"]').first().textContent({ timeout: 2_000 }).catch(() => '');
const byEmail = (who) => `browser.${who}.${RUN_ID}@example.com`;

/** A signed-in person: { email, session, page }. */
async function person(browser, email, password = PASSWORD) {
  const session = await newSession(browser);
  const page = await session.context.newPage();
  const landed = await signIn(page, email, password);
  return { email, session, page, landed };
}

/** Creates an account through the sign-up page and confirms its email address with the mailed link. */
async function signUp(browser, who, { lastName, role = 'Traveler / Pilgrim' } = {}) {
  const email = byEmail(who);
  const session = await newSession(browser);
  const page = await session.context.newPage();
  const offset = logSize();
  await open(page, '/signup');
  await page.getByRole('button', { name: role }).click();
  await page.fill('#signup-firstName', 'Browser');
  await page.fill('#signup-lastName', lastName ?? `${who}-${RUN_ID}`);
  await page.fill('#signup-email', email);
  await page.fill('#signup-password', NEW_PASSWORD);
  await page.locator('#signup-terms').check();
  await page.locator('form button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/signup'), { timeout: 60_000 });
  await settle(page);
  const link = await mailedLink(offset, email, /verify-email/);
  if (!link) throw new Error(`no confirmation mail for ${who}`);
  await open(page, link);
  await page.getByRole('button', { name: 'Confirm email address' }).click();
  if (!(await hasText(page, /Email confirmed/, 20_000))) throw new Error(`the email address of ${who} was not confirmed`);
  return { email, session, page, name: `Browser ${lastName ?? `${who}-${RUN_ID}`}` };
}
const leave = (...people) => Promise.all(people.filter(Boolean).map((p) => p.session.context.close()));

// ─── Google account ─────────────────────────────────────────────────────────────────
/** Signs in with the local Google stand-in; from /signup the person first agrees to the Terms. */
async function google(browser, email, from) {
  const session = await newSession(browser);
  const page = await session.context.newPage();
  await open(page, from);
  if (from === '/signup') {
    await page.getByRole('button', { name: 'Traveler / Pilgrim' }).click();
    await page.locator('#signup-terms').check();
  }
  await page.getByRole('link', { name: /Google/ }).click();
  await page.getByTestId('stub-banner').waitFor({ timeout: 20_000 });
  await page.fill('input[name="email"]', email);
  await page.locator('button[value="allow"]').click();
  await page.waitForURL((u) => u.origin === new URL(BASE).origin && !u.pathname.startsWith('/proxy-api'), { timeout: 30_000 });
  await settle(page);
  return { email, session, page };
}

async function chooseNewPassword(browser, link, password) {
  const session = await newSession(browser);
  const page = await session.context.newPage();
  await open(page, link);
  const fields = page.locator('input[type="password"]');
  await fields.first().waitFor({ timeout: 20_000 });
  for (let i = 0; i < (await fields.count()); i += 1) await fields.nth(i).fill(password);
  await page.locator('form button[type="submit"]').first().click();
  const saved = await hasText(page, /Password saved|already used|expired|not valid/, 20_000);
  const said = saved ? await text(page) : '';
  await session.context.close();
  return said;
}

async function googleAccount(browser) {
  const status = await (await fetch(`${BASE}/proxy-api/auth/google/status`)).json().catch(() => null);
  if (status?.data?.mode !== 'local-stub') {
    note('Google sign-up not run: the API does not use the local Google stand-in', JSON.stringify(status?.data ?? null));
    return;
  }
  const email = byEmail('google');
  const refused = await google(browser, email, '/login');
  check('Google sign-in without an account sends the person to sign up', await hasText(refused.page, /Create your account first/), path_(refused.page));
  await leave(refused);
  const g = await google(browser, email, '/signup');
  check('Google sign-up creates the account and welcomes the person', await hasText(g.page, /Welcome to Umrah Connect/), path_(g.page));
  await g.page.getByRole('button', { name: 'Continue' }).or(g.page.getByRole('link', { name: 'Continue' })).first().click();
  await g.page.waitForURL((u) => !u.pathname.startsWith('/auth/callback'), { timeout: 30_000 });
  let offset = logSize();
  await open(g.page, '/settings');
  await g.page.getByRole('button', { name: 'Email me a link to set a password' }).click();
  const first = await mailedLink(offset, email, /reset-password/);
  check('Settings emails a link to set a password', !!first);
  offset = logSize();
  const c = await newSession(browser);
  const login = await c.context.newPage();
  await open(login, '/login');
  await login.fill('#signin-email', email);
  await login.getByRole('button', { name: 'Forgot password?' }).click();
  const second = await mailedLink(offset, email, /reset-password/);
  check('the sign-in page emails one too', !!second && second !== first);
  await c.context.close();
  if (!first || !second) return leave(g);
  check('the older link no longer works', /already used|expired/i.test(await chooseNewPassword(browser, first, NEW_PASSWORD)));
  check('the newer link sets the password', /Password saved/.test(await chooseNewPassword(browser, second, NEW_PASSWORD)));
  check('the link works once', /already used/i.test(await chooseNewPassword(browser, second, `${NEW_PASSWORD}x`)));
  const withPassword = await person(browser, email, NEW_PASSWORD);
  check('the Google account now also signs in with its password', !withPassword.landed.startsWith('/login'), withPassword.landed);
  const again = await google(browser, email, '/login');
  check('and still with Google', !/^\/(login|auth)/.test(path_(again.page)), path_(again.page));
  await leave(g, withPassword, again);
}

// ─── Request to payment ───────────────────────────────────────────────────────
async function request(browser) {
  const title = `Room near the Haram ${RUN_ID}`;
  const offer = `Deluxe room with breakfast ${RUN_ID}`;
  const traveler = await person(browser, 'traveler@umrahconnect.dev');
  const hotel = await person(browser, HOTEL);
  const t = traveler.page;
  const h = hotel.page;

  await open(t, '/requests');
  await t.getByRole('button', { name: 'New request' }).click();
  let dialog = t.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Post request' }).click();
  check('an empty request is refused with a reason', await dialog.getByText('Describe what you need in the title.').isVisible());
  await dialog.getByRole('button', { name: 'Hotel room' }).click();
  await dialog.getByLabel('Title *').fill(title);
  await dialog.getByLabel('City').fill('Makkah');
  await dialog.getByLabel('Budget min (SAR)').fill('3000');
  await dialog.getByLabel('Budget max (SAR)').fill('6000');
  await dialog.getByRole('button', { name: 'Post request' }).dblclick();
  check('the traveler posts a request', await toast(t, /Request posted/), await alertText(t));
  const posted = calls(traveler.session, 'POST', /marketplace-requests|\/requests$/);
  check('a double click posts it once', posted.length === 1, posted.map((c) => `${c.status} ${c.url}`).join());
  await t.getByRole('link', { name: new RegExp(title) }).first().click();
  await t.waitForURL(/\/requests\/[^/]+$/, { timeout: 20_000 });
  const url = path_(t);

  await open(h, '/requests');
  await h.getByRole('tab', { name: 'Open requests' }).click();
  await h.getByRole('link', { name: new RegExp(title) }).first().click({ timeout: 20_000 });
  await h.waitForURL(new RegExp(`${url}$`), { timeout: 20_000 });
  check('the hotel finds the request among the open ones', true, url);
  await h.getByRole('button', { name: 'Send an offer' }).click();
  dialog = h.getByRole('dialog');
  await dialog.getByLabel('Title *').fill(offer);
  await dialog.getByLabel(/^Price/).fill('4500.50');
  await dialog.getByRole('button', { name: 'Send offer' }).click();
  check('the hotel sends an offer', await toast(h, /Offer sent/), await alertText(h));

  await open(t, url);
  check('the traveler sees the offer and its price', (await hasText(t, new RegExp(offer))) && /4,?500\.50/.test(await text(t)));
  await t.getByRole('button', { name: 'Accept' }).click();
  check('the traveler accepts it', await toast(t, /Offer accepted/));
  await t.getByRole('button', { name: 'Convert to booking' }).click();
  await t.getByRole('dialog').getByRole('button', { name: 'Create booking' }).click();
  check('and turns it into a booking', await toast(t, /Booking created/), await alertText(t));
  await open(h, url);
  check('the hotel sees its offer accepted', await hasText(h, /Accepted/));

  await open(t, '/my-bookings');
  await t.getByRole('button', { name: 'Pay booking' }).first().click();
  const pay = t.getByRole('button', { name: /Complete test payment of/ });
  await pay.waitFor({ timeout: 30_000 });
  check('the checkout asks for the agreed amount', /4,?500\.50/.test(await pay.textContent()), await pay.textContent());
  await pay.click();
  check('the payment is confirmed', await hasText(t, /Payment confirmed/, 30_000));
  const bookings = await api(t, traveler.session, 'GET', '/marketplace/bookings/mine');
  const mine = (bookings.body?.data ?? []).find((b) => b.listing?.name === offer);
  check('the server holds the booking as paid', mine?.paymentStatus === 'PAID' && Number(mine?.totalAmountCents) === 450_050, `${bookings.status} ${mine?.status} ${mine?.paymentStatus} ${mine?.totalAmountCents}`);
  await shot(t, 'request-paid');

  // Without a published listing, the agreed offer is kept as an archived listing of the hotel, which holds the booking.
  await open(h, '/marketplace?tab=mine');
  await h.getByRole('link', { name: offer }).first().click();
  await h.getByRole('tab', { name: 'Bookings (1)' }).click({ timeout: 20_000 });
  const row = h.locator('main').getByText(/4,?500\.50/).first();
  check('the hotel finds the booking under its listings', await row.waitFor({ timeout: 15_000 }).then(() => true, () => false));
  check('and sees it paid', await hasText(h, /\bpaid\b/i), path_(h));
  await shot(h, 'request-seller');
  await leave(traveler, hotel);
}

// ─── Messages and safety ──────────────────────────────────────────────────────
async function startConversation(from, to) {
  // People can be found once they have opened a community page.
  await open(to.page, '/social');
  await open(from.page, '/messages');
  await from.page.getByRole('button', { name: 'New message' }).click();
  const dialog = from.page.getByRole('dialog');
  await dialog.getByLabel('Search people').fill(to.name);
  await dialog.getByRole('button', { name: new RegExp(to.name) }).first().click({ timeout: 20_000 });
  await from.page.waitForURL(/\/messages\?c=/, { timeout: 20_000 });
}
async function say(p, body) {
  await p.page.getByLabel('Type a message').fill(body);
  await p.page.getByRole('button', { name: 'Send', exact: true }).click();
  await settle(p.page);
}
const conversation = (p) => p.page.getByRole('region', { name: 'Conversation' });
const sees = (p, body) => conversation(p).getByText(body).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);

async function messages(browser) {
  const [amina, bilal] = [await signUp(browser, 'amina'), await signUp(browser, 'bilal')];
  await startConversation(amina, bilal);
  await say(amina, `Salam from Amina ${RUN_ID}`);
  check('a sent message shows in the conversation', await sees(amina, `Salam from Amina ${RUN_ID}`));
  await open(bilal.page, '/messages');
  check('the other person receives it', await sees(bilal, `Salam from Amina ${RUN_ID}`));
  await say(bilal, `Walaikum salam from Bilal ${RUN_ID}`);
  await open(amina.page, '/messages');
  check('the reply arrives', await sees(amina, `Walaikum salam from Bilal ${RUN_ID}`));
  await leave(amina, bilal);
}

async function safety(browser) {
  const [author, reader] = [await signUp(browser, 'author'), await signUp(browser, 'reader')];
  const body = `Message to report ${RUN_ID}`;
  await startConversation(author, reader);
  await say(author, body);
  await open(reader.page, '/messages');
  check('the reader receives the message', await sees(reader, body));
  await reader.page.getByRole('button', { name: `Report message from ${author.name}` }).click();
  let dialog = reader.page.getByRole('dialog');
  check('a report needs a reason', await dialog.getByRole('button', { name: 'Send report' }).isDisabled());
  await dialog.getByRole('radio').first().check();
  await dialog.getByRole('button', { name: 'Send report' }).click();
  check('the reader reports the message', await toast(reader.page, /Reported/), await alertText(reader.page));

  await conversation(reader).getByRole('button', { name: 'Block', exact: true }).click();
  dialog = reader.page.getByRole('alertdialog').or(reader.page.getByRole('dialog'));
  await dialog.getByRole('button', { name: 'Block', exact: true }).click();
  check('the reader blocks the author', await toast(reader.page, /is blocked/));
  const blocked = `After the block ${RUN_ID}`;
  await say(author, blocked);
  check('the blocked person’s message is refused', calls(author.session, 'POST', /conversations\/[^/]+\/messages$/).at(-1)?.status === 403, calls(author.session, 'POST', /messages$/).map((c) => c.status).join());
  await open(reader.page, '/settings');
  const unblock = reader.page.getByRole('button', { name: `Unblock ${author.name}` });
  check('Settings lists the blocked person', await unblock.waitFor({ timeout: 15_000 }).then(() => true, () => false));
  await unblock.click();
  check('and unblocks them', await toast(reader.page, /is unblocked/));
  await open(author.page, '/messages');
  await say(author, `After the unblock ${RUN_ID}`);
  await open(reader.page, '/messages');
  check('messages arrive again', (await sees(reader, `After the unblock ${RUN_ID}`)) && !(await text(reader.page)).includes(blocked));

  const platform = await person(browser, SUPER);
  await open(platform.page, '/admin-reports');
  const report = platform.page.locator('li').filter({ hasText: body }).first();
  check('the platform sees the report', await report.waitFor({ timeout: 15_000 }).then(() => true, () => false));
  await report.getByRole('button', { name: /^Remove/ }).click();
  await platform.page.getByRole('dialog').getByRole('button', { name: /^Remove/ }).click();
  check('and removes the message', await toast(platform.page, /was removed/));
  await open(reader.page, '/messages');
  check('which the reader no longer sees', !(await conversation(reader).innerText()).includes(body));
  await leave(author, reader, platform);
}

// ─── Account deletion ─────────────────────────────────────────────────────────
async function deletion(browser) {
  const p = await signUp(browser, 'leaver');
  const other = await person(browser, p.email, NEW_PASSWORD);
  await open(p.page, '/settings');
  await p.page.getByRole('button', { name: 'Delete account' }).click();
  await p.page.fill('#delete-account-password', 'not-the-password');
  await p.page.getByRole('button', { name: 'Delete my account' }).click();
  await settle(p.page);
  check('a wrong password deletes nothing', path_(p.page) === '/settings' && calls(p.session, 'DELETE', /auth\/me$/).at(-1)?.status >= 400, calls(p.session, 'DELETE', /auth\/me$/).map((c) => c.status).join());
  await p.page.fill('#delete-account-password', NEW_PASSWORD);
  await p.page.getByRole('button', { name: 'Delete my account' }).click();
  await p.page.waitForURL((u) => u.pathname === '/login', { timeout: 30_000 }).catch(() => {});
  check('the right password deletes the account and signs it out', path_(p.page) === '/login', path_(p.page));
  await open(other.page, '/settings');
  check('its other device is signed out too', path_(other.page) === '/login', path_(other.page));
  const again = await person(browser, p.email, NEW_PASSWORD).catch((e) => ({ refused: e.message }));
  check('the account cannot sign in any more', !!again.refused, again.landed ?? again.refused);
  await leave(p, other, again.session ? again : null);
}

if (!API_LOG) {
  console.error('API_LOG is required: these journeys follow the links people receive by email.');
  process.exit(2);
}
await runSections('handoffs', { google: googleAccount, request, messages, safety, deletion });
