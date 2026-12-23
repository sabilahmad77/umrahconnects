#!/usr/bin/env node
/**
 * Starts the whole site on this computer for a review by hand: sample data, one test login for each role, and a
 * page that shows the emails the site would have sent.
 *
 *   pnpm review:start            start; what you entered last time is still there
 *   pnpm review:start --reset    delete everything entered and begin again from the sample data
 *   Ctrl+C                       stop
 *
 * Needs PostgreSQL running on this computer, with a login that may create databases and roles. It is taken from
 * REVIEW_DATABASE_URL, else MIGRATE_DATABASE_URL in platform/api/.env, else your own user name without a
 * password. Only that server is used: the review has its own database, `uc_owner_review`.
 *
 * The test logins, the emails, uploaded files and logs are kept in .review/, which Git ignores. Everything
 * listens on this computer only. Payments use the built-in sandbox; no real email, card or Google service is used.
 *
 *   REVIEW_PORT    website port (default 3100); the API and the email page use the next two
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = path.join(ROOT, 'platform/api');
const WEB = path.join(ROOT, 'apps/web');
const HOME = path.join(ROOT, '.review');
const FILES = {
  settings: path.join(HOME, 'settings.json'),
  logins: path.join(HOME, 'logins.txt'),
  emails: path.join(HOME, 'emails.txt'),
  storage: path.join(HOME, 'storage'),
  logs: path.join(HOME, 'logs'),
};
const DATABASE = 'uc_owner_review';
const PORT = Number(process.env.REVIEW_PORT ?? 3100);
const [API_PORT, MAIL_PORT] = [PORT + 1, PORT + 2];
const SITE = `http://localhost:${PORT}`;
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const RESET = process.argv.includes('--reset');

/** The accounts that prisma/seed.ts and prisma/scripts/seed-demo-roles.ts create. */
const LOGINS = [
  ['Traveler', 'traveler@umrahconnect.dev'],
  ['Travel agency: administrator', 'admin@alharamain.sa'],
  ['Travel agency: staff', 'staff@alharamain.sa'],
  ['Travel agency: finance', 'finance@alharamain.sa'],
  ['Travel agency: visa officer', 'visa.officer@alharamain.sa'],
  ['Hotel', 'hotel@makkahgrand.dev'],
  ['Transport company', 'transport@haramaintransport.dev'],
  ['Visa agency', 'visa@fastvisa.dev'],
  ['Platform administrator', 'superadmin@umrahconnect.dev'],
  ['A second travel agency', 'admin@baitussalam.co.id'],
];

const children = [];
let stopping = false;

function stop(code) {
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exit(code);
}

function fail(message) {
  console.error(`\n${message}`);
  stop(1);
}

const secret = () => randomBytes(32).toString('hex');

/** Easy to copy by hand: no letters or digits that look alike. */
function password() {
  const letters = 'abcdefghjkmnpqrstuvwxyz';
  const group = () => Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('');
  return `Umrah-${group()}-${group()}-${randomInt(22, 99)}`;
}

function readSettings() {
  if (!fs.existsSync(FILES.settings)) return null;
  return JSON.parse(fs.readFileSync(FILES.settings, 'utf8'));
}

const writePrivate = (file, text) => {
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
};
const saveSettings = (settings) => writePrivate(FILES.settings, `${JSON.stringify(settings, null, 2)}\n`);

function ownerUrl() {
  let raw = process.env.REVIEW_DATABASE_URL;
  const file = path.join(API, '.env');
  if (!raw && fs.existsSync(file)) raw = fs.readFileSync(file, 'utf8').match(/^MIGRATE_DATABASE_URL=["']?([^"'\r\n]+)/m)?.[1];
  const url = new URL(raw || `postgresql://${encodeURIComponent(os.userInfo().username)}@localhost:5432/postgres`);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    fail(`The database address points to ${url.hostname}. The review site only uses a database on this computer.`);
  }
  url.search = '';
  return url;
}

function withDatabase(url, database, user = {}) {
  const copy = new URL(url);
  copy.pathname = `/${database}`;
  Object.assign(copy, user);
  return copy.toString();
}

/** Homebrew does not put psql of a versioned PostgreSQL on the path. */
function findPsql() {
  const folders = ['/opt/homebrew', '/usr/local'].flatMap((prefix) =>
    ['postgresql@17', 'postgresql@16', 'postgresql@15', 'libpq'].map((name) => `${prefix}/opt/${name}/bin/psql`));
  folders.push('/Applications/Postgres.app/Contents/Versions/latest/bin/psql');
  const found = ['psql', ...folders].find((command) => spawnSync(command, ['--version']).status === 0);
  return found ?? fail('PostgreSQL was not found on this computer. NEW_MAC_HANDOFF.md explains how to install it.');
}

/** Runs a preparation step, with its output in a log file. */
function step(name, command, args, { cwd = API, env = {} } = {}) {
  process.stdout.write(`… ${name}`);
  const started = Date.now();
  const log = path.join(FILES.logs, `${name.replace(/\W+/g, '-')}.log`);
  const run = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 28 });
  fs.writeFileSync(log, `${run.stdout ?? ''}${run.stderr ?? ''}`);
  if (run.status !== 0) {
    console.error(`\n${run.stdout ?? ''}${run.stderr ?? run.error}`.slice(-3000));
    fail(`This step failed: ${name}. Full output: ${log}`);
  }
  console.log(`\r✓ ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
}

function start(name, args, cwd, env, onOutput) {
  const log = fs.createWriteStream(path.join(FILES.logs, `${name}.log`));
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text) => {
      log.write(text);
      onOutput?.(text);
    });
  }
  child.on('exit', () => {
    if (!stopping) fail(`The ${name} stopped. Its log: ${path.join(FILES.logs, `${name}.log`)}`);
  });
}

const portFree = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });

async function ready(name, url) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const answer = await fetch(url, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    if (answer?.ok) return;
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }
  fail(`The ${name} did not answer in time. Logs: ${FILES.logs}`);
}

/** Identifies the code a build was made from; null when there are changes that are not committed. */
function codeVersion() {
  const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  const [head, changes] = [git('rev-parse', 'HEAD'), git('status', '--porcelain')];
  return head.status === 0 && changes.status === 0 && !changes.stdout.trim() ? `${head.stdout.trim()} ${PORT}` : null;
}

function build() {
  const version = codeVersion();
  const marks = [path.join(API, 'dist/.review-build'), path.join(WEB, '.next/.review-build')];
  const buildId = () => fs.readFileSync(path.join(WEB, '.next/BUILD_ID'), 'utf8');
  try {
    if (version && marks.every((mark) => fs.readFileSync(mark, 'utf8') === `${version} ${buildId()}`)) return;
  } catch {
    // No earlier build of this version.
  }
  console.log('Building the site. This takes a few minutes the first time and after an update.');
  // pnpm gives its own path to the scripts it runs.
  const pnpm = process.env.npm_execpath;
  const [command, first] = pnpm && /\.c?js$/.test(pnpm) ? [process.execPath, [pnpm]] : [pnpm ?? 'pnpm', []];
  step('install the project packages', command, [...first, 'install', '--frozen-lockfile'], { cwd: ROOT, env: { CI: '1' } });
  step('prepare the database client', 'npx', ['prisma', 'generate']);
  step('build the API', 'npx', ['nest', 'build']);
  step('build the website', 'npx', ['next', 'build'], {
    cwd: WEB,
    env: { NODE_ENV: 'production', API_PROXY_ORIGIN: API_ORIGIN, NEXT_PUBLIC_API_URL: '/proxy-api', NEXT_TELEMETRY_DISABLED: '1' },
  });
  for (const mark of marks) fs.writeFileSync(mark, `${version} ${buildId()}`);
}

const sql = (url, ...args) => [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args];

/** Before the build, so that a PostgreSQL that is not running is noticed at once. Returns whether the database exists. */
function checkDatabase(owner, psql, settings) {
  const query = `SELECT count(*) FROM pg_database WHERE datname = '${DATABASE}'`;
  const run = spawnSync(psql, sql(withDatabase(owner, 'postgres'), '-At', '-c', query), { encoding: 'utf8' });
  if (run.status !== 0) {
    fail(`PostgreSQL on ${owner.hostname}:${owner.port || 5432} did not accept the login.\n${run.stderr.trim()}\nStart PostgreSQL, or set REVIEW_DATABASE_URL to a login that may create databases.`);
  }
  const exists = run.stdout.trim() === '1';
  if (exists && !settings.created && !RESET) {
    fail(`There is already a database ${DATABASE}, but .review/ no longer has its logins. Run: pnpm review:start --reset`);
  }
  return exists;
}

function prepareDatabase(owner, psql, settings, exists) {
  const url = withDatabase(owner, DATABASE);
  const env = {
    NODE_ENV: 'development', DATABASE_URL: url, MIGRATE_DATABASE_URL: url, DEMO_PASSWORD: settings.password,
    JWT_SECRET: settings.jwt, JWT_REFRESH_SECRET: settings.refresh, KAFKA_ENABLED: 'false', MAIL_DRIVER: 'log', PAYMENT_PROVIDER: 'sandbox',
  };
  const fresh = RESET || !exists || !settings.seeded;
  if (fresh) {
    saveSettings(Object.assign(settings, { created: true, seeded: false }));
    fs.rmSync(FILES.storage, { recursive: true, force: true });
    fs.rmSync(FILES.emails, { force: true });
    step('create an empty database', psql, sql(withDatabase(owner, 'postgres'), '-c', `DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`, '-c', `CREATE DATABASE "${DATABASE}"`));
  }
  step('bring the database up to date', 'npx', ['prisma', 'migrate', 'deploy'], { env });
  step('create the restricted database login', psql, sql(url, '-f', 'prisma/rls/runtime-role.sql'), {
    env: { UC_RUNTIME_LOGIN: DATABASE, UC_RUNTIME_PASSWORD: settings.databasePassword },
  });
  if (fresh) {
    for (const [name, file] of [
      ['sample organizations and bookings', 'seed.ts'],
      ['sample hotels, transport and visas', 'seed-modules.ts'],
      ['sample marketplace', 'seed-marketplace.ts'],
      ['a login for each role', 'scripts/seed-demo-roles.ts'],
    ]) step(`add ${name}`, 'npx', ['ts-node', '--transpile-only', `prisma/${file}`], { env });
    saveSettings(Object.assign(settings, { seeded: true }));
  }
  return withDatabase(owner, DATABASE, { username: DATABASE, password: settings.databasePassword });
}

/** Copies the emails out of the API's output, where development mode prints them (see mail.service.ts). */
function emailCollector() {
  let rest = '';
  let inEmail = false;
  return (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (line.startsWith('[dev-mail] ')) inEmail = true;
      // eslint-disable-next-line no-control-regex
      else if (/^(?:\x1b\[[\d;]*m)*\[Nest\]/.test(line)) inEmail = false;
      if (inEmail) fs.appendFileSync(FILES.emails, `${line}\n`, { mode: 0o600 });
    }
  };
}

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function emailPage() {
  const text = fs.existsSync(FILES.emails) ? fs.readFileSync(FILES.emails, 'utf8') : '';
  const emails = text.split(/^\[dev-mail\] /m).slice(1).reverse().map((email) => {
    const [, to, subject, body] = email.match(/^to=(\S*) subject="(.*)"\n([\s\S]*)$/) ?? [null, '', '', email];
    const linked = escapeHtml(body.trim()).replace(/https?:\/\/[^\s<]+/g, (link) => `<a href="${link}">${link}</a>`);
    return `<article><h2>${escapeHtml(subject)}</h2><p>To ${escapeHtml(to)}</p><pre dir="auto">${linked}</pre></article>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="10"><title>Emails from the review site</title>
<style>body{font:16px/1.5 system-ui;max-width:44rem;margin:2rem auto;padding:0 1rem;color:#1f2937}article{border-top:1px solid #d1d5db;padding:1rem 0}
h2{font-size:1.1rem;margin:0}p{margin:.25rem 0;color:#4b5563}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}</style>
<h1>Emails from the review site</h1><p>Nothing is really sent. Newest first; this page refreshes itself.</p>
${emails.join('\n') || '<p>No emails yet.</p>'}</html>`;
}

/** The emails hold sign-in links, so other sites open in the same browser must not be able to read them. */
function serveEmails() {
  const hosts = [`localhost:${MAIL_PORT}`, `127.0.0.1:${MAIL_PORT}`];
  http.createServer((request, response) => {
    if (!hosts.includes(request.headers.host)) return response.writeHead(403).end();
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    return response.end(emailPage());
  }).listen(MAIL_PORT, '127.0.0.1');
}

function writeLogins(settings) {
  const width = Math.max(...LOGINS.map(([role]) => role.length));
  writePrivate(FILES.logins, [
    `Test logins for ${SITE}/login`,
    'They exist only on this computer. Do not share this file.',
    '',
    `Password for every login below:  ${settings.password}`,
    '',
    ...LOGINS.map(([role, email]) => `${role.padEnd(width)}  ${email}`),
    '',
  ].join('\n'));
}

async function main() {
  for (const port of [PORT, API_PORT, MAIL_PORT]) {
    if (!(await portFree(port))) fail(`Port ${port} is already in use. The review site may be running in another window; otherwise set REVIEW_PORT to another number.`);
  }
  fs.mkdirSync(FILES.logs, { recursive: true, mode: 0o700 });
  const settings = readSettings() ?? { password: password(), databasePassword: secret(), jwt: secret(), refresh: secret() };
  const owner = ownerUrl();
  const psql = findPsql();
  const exists = checkDatabase(owner, psql, settings);
  build();
  const databaseUrl = prepareDatabase(owner, psql, settings, exists);
  writeLogins(settings);
  fs.appendFileSync(FILES.emails, '', { mode: 0o600 });

  const proxySecret = secret();
  // The API runs outside its own folder so that platform/api/.env cannot add settings, such as live keys.
  start('API', [path.join(API, 'dist/src/main.js')], HOME, {
    NODE_ENV: 'development', HOST: '127.0.0.1', PORT: String(API_PORT), DATABASE_URL: databaseUrl,
    JWT_SECRET: settings.jwt, JWT_REFRESH_SECRET: settings.refresh, WEB_URL: SITE, CORS_ORIGINS: SITE,
    PROXY_SHARED_SECRET: proxySecret, CLIENT_IP_HEADER: 'x-vercel-forwarded-for', THROTTLE_DISABLED: 'true',
    STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: FILES.storage, PAYMENT_PROVIDER: 'sandbox', KAFKA_ENABLED: 'false', MAIL_DRIVER: 'log',
  }, emailCollector());
  await ready('API', `${API_ORIGIN}/api/v1/health`);
  start('website', [path.join(WEB, 'node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', String(PORT)], WEB, {
    NODE_ENV: 'production', API_PROXY_ORIGIN: API_ORIGIN, PROXY_SHARED_SECRET: proxySecret, NEXT_TELEMETRY_DISABLED: '1',
  });
  await ready('website', `${SITE}/proxy-api/health`);
  serveEmails();

  console.log(`
The site is ready.

  Website       ${SITE}
  Test logins   ${path.relative(process.cwd(), FILES.logins)}
  Emails        http://localhost:${MAIL_PORT}

Keep this window open. Press Ctrl+C to stop; what you enter is kept for next time.`);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    console.log('\nStopped.');
    stop(0);
  });
}
main().catch((error) => fail(error.stack));
