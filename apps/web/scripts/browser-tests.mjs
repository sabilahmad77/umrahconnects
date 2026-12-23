#!/usr/bin/env node
/**
 * Runs the browser tests from nothing: creates a throwaway database with the demo accounts, builds and starts
 * the API and the website with local stand-ins, runs the suites, and stops everything it started.
 *
 *   pnpm --filter @umrah-connects/web test:browser                       every suite
 *   pnpm --filter @umrah-connects/web test:browser handoffs              one suite
 *   pnpm --filter @umrah-connects/web test:browser journeys:email,golden some groups of a suite
 *
 * Suites: journeys (sessions, payments, documents, email, roles, forms, keyboard, booking to refund),
 * workflows (the actions of every screen) and handoffs (journeys between people, and Google accounts).
 *
 * Stand-ins: the sandbox payment provider for Stripe, and google-oidc-stub.mjs and smtp-stub.mjs in
 * platform/api/test/support for Google and the mail server. Nothing leaves this machine, so real Stripe, Google and email delivery are NOT tested.
 * The `csp` group of journeys needs js.stripe.com and runs only when it is named.
 *
 * Needs: a local PostgreSQL 16 with an owner login that may create databases and roles, `psql`, Chrome, and
 * playwright-core (see route-crawl.mjs for CHROME_PATH and PLAYWRIGHT_CORE_PATH).
 *
 *   BROWSER_TEST_DATABASE_URL  any database of that owner; default MIGRATE_DATABASE_URL from platform/api/.env.
 *                              Only the server is used: the tests get their own database, `uc_browser_test_<port>`,
 *                              which is dropped and created again on every run. Refused unless it is on this machine.
 *   BROWSER_TEST_PORT          website port (default 3200); the API and the two stand-ins use the next three
 *   BROWSER_TEST_OUT           logs, reports and screenshots (default: a new temporary directory)
 *   BROWSER_TEST_SKIP_BUILD=1  use the last builds; only valid when they were made by this script on the same port
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.dirname(SCRIPTS);
const API = path.resolve(WEB, '../../platform/api');
const PORT = Number(process.env.BROWSER_TEST_PORT ?? 3200);
const [API_PORT, GOOGLE_PORT, MAIL_PORT] = [PORT + 1, PORT + 2, PORT + 3];
const DATABASE = `uc_browser_test_${PORT}`;
const OUT = path.resolve(process.env.BROWSER_TEST_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'uc-browser-tests-')));
const SUITES = {
  journeys: 'session,payments,documents,email,roles,forms,keyboard,golden',
  workflows: '',
  handoffs: '',
};
const secret = () => randomBytes(32).toString('hex');
const children = [];

function fail(message) {
  console.error(message);
  stopAll();
  process.exit(2);
}

function ownerUrl() {
  let raw = process.env.BROWSER_TEST_DATABASE_URL;
  const file = path.join(API, '.env');
  if (!raw && fs.existsSync(file)) raw = fs.readFileSync(file, 'utf8').match(/^MIGRATE_DATABASE_URL=["']?([^"'\r\n]+)/m)?.[1];
  if (!raw) fail('Set BROWSER_TEST_DATABASE_URL to a local PostgreSQL owner login.');
  const url = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) fail(`Refusing to run against ${url.hostname}: these tests only use a database on this machine.`);
  url.search = '';
  return url;
}

const withDatabase = (url, database, user = {}) => {
  const copy = new URL(url);
  copy.pathname = `/${database}`;
  Object.assign(copy, user);
  return copy.toString();
};

/** Runs a preparation step, with its output in a log file. */
function step(name, command, args, { cwd = API, env = {} } = {}) {
  const started = Date.now();
  const log = path.join(OUT, `${name.replace(/\W+/g, '-')}.log`);
  const run = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 28 });
  fs.writeFileSync(log, `${run.stdout ?? ''}${run.stderr ?? ''}`);
  if (run.status !== 0) {
    console.error(`${run.stdout ?? ''}${run.stderr ?? run.error}`.slice(-3000));
    fail(`${name} failed. Full output: ${log}`);
  }
  console.log(`✓ ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
}

function start(name, args, cwd, env) {
  const log = path.join(OUT, `${name}.log`);
  const fd = fs.openSync(log, 'w');
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  children.push(child);
  return { child, log };
}

function stopAll() {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
}

const portFree = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });

async function ready(name, { child, log }, url) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && child.exitCode === null) {
    const answer = await fetch(url, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    if (answer?.ok) return;
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }
  console.error(fs.readFileSync(log, 'utf8').slice(-3000));
  fail(`${name} did not start. Full output: ${log}`);
}

function runSuite(name, groups, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SCRIPTS, `${name}.mjs`), ...groups], { cwd: WEB, env: { ...process.env, ...env }, stdio: 'inherit' });
    children.push(child);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const wanted = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SUITES)).map((arg) => {
    const [name, groups] = arg.split(':');
    if (!(name in SUITES)) fail(`Unknown suite ${name}. Available: ${Object.keys(SUITES).join(', ')}`);
    return { name, groups: (groups ?? SUITES[name]).split(',').filter(Boolean) };
  });
  fs.mkdirSync(OUT, { recursive: true });
  console.log(`Logs, reports and screenshots: ${OUT}`);
  for (const port of [PORT, API_PORT, GOOGLE_PORT, MAIL_PORT]) if (!(await portFree(port))) fail(`Port ${port} is in use. Set BROWSER_TEST_PORT.`);

  const owner = ownerUrl();
  const ownerDatabase = withDatabase(owner, DATABASE);
  const runtime = { username: `uc_browser_test_${PORT}`, password: secret() };
  const demoPassword = 'Admin@1234'; // the documented password that prisma/seed.ts gives every demo account
  const origin = `http://localhost:${PORT}`;
  const apiOrigin = `http://127.0.0.1:${API_PORT}`;

  if (!process.env.BROWSER_TEST_SKIP_BUILD) {
    step('generate the database client', 'npx', ['prisma', 'generate']);
    step('build the API', 'npx', ['nest', 'build']);
    step('build the website', 'npx', ['next', 'build'], { cwd: WEB, env: { API_PROXY_ORIGIN: apiOrigin, NEXT_TELEMETRY_DISABLED: '1' } });
  }
  step('create the database', 'psql', [
    withDatabase(owner, 'postgres'), '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-c', `DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`, '-c', `CREATE DATABASE "${DATABASE}"`,
  ]);
  const seedEnv = { NODE_ENV: 'development', DATABASE_URL: ownerDatabase, MIGRATE_DATABASE_URL: ownerDatabase, DEMO_PASSWORD: demoPassword,
    // The demo roles are given by the server's own code, which does not start without its keys.
    JWT_SECRET: secret(), JWT_REFRESH_SECRET: secret() };
  step('apply the migrations', 'npx', ['prisma', 'migrate', 'deploy'], { env: seedEnv });
  step('create the restricted login', 'psql', [ownerDatabase, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', 'prisma/rls/runtime-role.sql'], {
    env: { UC_RUNTIME_LOGIN: runtime.username, UC_RUNTIME_PASSWORD: runtime.password },
  });
  for (const seed of ['seed.ts', 'seed-modules.ts', 'seed-marketplace.ts', 'scripts/seed-demo-roles.ts']) {
    step(`load ${seed}`, 'npx', ['ts-node', '--transpile-only', `prisma/${seed}`], { env: seedEnv });
  }

  const google = { id: 'stub-client.apps.googleusercontent.test', secret: secret(), redirect: `${origin}/proxy-api/auth/google/callback` };
  const proxySecret = secret();
  const storage = path.join(OUT, 'storage');
  // The API runs outside its own folder so that a developer's platform/api/.env cannot add settings.
  const stub = start('google', [path.join(API, 'test/support/google-oidc-stub.mjs')], OUT, {
    STUB_PORT: String(GOOGLE_PORT), STUB_CLIENT_ID: google.id, STUB_CLIENT_SECRET: google.secret, STUB_REDIRECT_URIS: google.redirect,
  });
  const mailFile = path.join(OUT, 'mail.log');
  start('mail-server', [path.join(API, 'test/support/smtp-stub.mjs')], OUT, { STUB_PORT: String(MAIL_PORT), STUB_MAIL_FILE: mailFile });
  const api = start('api', [path.join(API, 'dist/src/main.js')], OUT, {
    NODE_ENV: 'development', PORT: String(API_PORT), DATABASE_URL: withDatabase(owner, DATABASE, runtime),
    JWT_SECRET: secret(), JWT_REFRESH_SECRET: secret(), WEB_URL: origin, CORS_ORIGINS: origin,
    PROXY_SHARED_SECRET: proxySecret, CLIENT_IP_HEADER: 'x-vercel-forwarded-for', THROTTLE_DISABLED: 'true',
    STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: storage, PAYMENT_PROVIDER: 'sandbox', KAFKA_ENABLED: 'false',
    MAIL_DRIVER: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(MAIL_PORT), SMTP_SECURE: 'false', SMTP_USER: 'browser-tests', SMTP_PASS: 'browser-tests', MAIL_FROM: 'noreply@example.com',
    GOOGLE_OIDC_STUB_URL: `http://127.0.0.1:${GOOGLE_PORT}`, GOOGLE_CLIENT_ID: google.id, GOOGLE_CLIENT_SECRET: google.secret, GOOGLE_REDIRECT_URI: google.redirect,
  });
  const web = start('web', [path.join(WEB, 'node_modules/next/dist/bin/next'), 'start', '-p', String(PORT)], WEB, {
    NODE_ENV: 'production', API_PROXY_ORIGIN: apiOrigin, PROXY_SHARED_SECRET: proxySecret, NEXT_TELEMETRY_DISABLED: '1',
  });
  await ready('The Google stand-in', stub, `http://127.0.0.1:${GOOGLE_PORT}/.well-known/openid-configuration`);
  await ready('The API', api, `${apiOrigin}/api/v1/health`);
  await ready('The website', web, `${origin}/proxy-api/health`);
  console.log(`✓ website, API and stand-ins are running on ${origin}`);

  const outcome = [];
  for (const { name, groups } of wanted) {
    console.log(`\n── ${name}${groups.length ? ` (${groups.join(', ')})` : ''}`);
    const started = Date.now();
    const code = await runSuite(name, groups, {
      CRAWL_BASE_URL: origin, CRAWL_PASSWORD: demoPassword, API_LOG: mailFile, STORAGE_DIR: storage,
      JOURNEY_OUT: path.join(OUT, name), WORKFLOW_OUT: path.join(OUT, name),
    });
    outcome.push({ name, code, minutes: ((Date.now() - started) / 60_000).toFixed(1) });
  }
  console.log('');
  for (const o of outcome) console.log(`${o.code ? '✗ FAILED' : '✓ passed'}  ${o.name} (${o.minutes} min)`);
  console.log(`Logs, reports and screenshots: ${OUT}`);
  stopAll();
  process.exit(outcome.some((o) => o.code) ? 1 : 0);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopAll();
    process.exit(130);
  });
}
main().catch((e) => fail(e.stack));
