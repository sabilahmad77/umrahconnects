/**
 * Runs the device tests in e2e/flows with Maestro, on an Android emulator or an iPhone simulator.
 *
 *   npm run e2e -- android            every flow
 *   npm run e2e -- ios --tags smoke   only the short set
 *   npm run e2e -- ios --only 09      only flows whose file name contains "09"
 *   npm run e2e -- android --no-seed  keep the test accounts as they are
 *   npm run e2e:check                 checks that the flows are well formed, without a device
 *
 * See e2e/README.md for what must be running first.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const api = join(repo, 'platform/api');
const args = process.argv.slice(2);
const target = args[0];
const option = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const stop = (message) => { console.error(message); process.exit(1); };

if (!['android', 'ios', 'check'].includes(target)) stop('Say where to run: npm run e2e -- android, or npm run e2e -- ios.');

const env = {
  ...process.env,
  PATH: [process.env.PATH, join(homedir(), '.maestro/bin')].join(delimiter),
  // Everything stays on this computer: no usage statistics, no update check, no hosted analysis.
  MAESTRO_CLI_NO_ANALYTICS: '1',
  MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
  MAESTRO_DISABLE_UPDATE_CHECK: 'true',
  // The first start on a simulator installs the driver, which can take minutes.
  MAESTRO_DRIVER_STARTUP_TIMEOUT: process.env.MAESTRO_DRIVER_STARTUP_TIMEOUT ?? '180000',
};
const run = (command, argv, options = {}) => spawnSync(command, argv, { stdio: 'inherit', env, cwd: here, ...options });
if (run('maestro', ['--version'], { stdio: 'ignore' }).status !== 0) stop('Maestro was not found. See e2e/README.md, "Install Maestro".');

const only = option('--only');
const flows = readdirSync(join(here, 'flows')).filter((f) => f.endsWith('.yaml') && (!only || f.includes(only))).sort().map((f) => join('flows', f));
if (!flows.length) stop(`No flow has "${only}" in its file name.`);

if (target === 'check') {
  const steps = readdirSync(join(here, 'steps')).map((f) => join('steps', f));
  process.exit([...steps, ...flows].map((f) => run('maestro', ['check-syntax', f]).status).some((s) => s !== 0) ? 1 : 0);
}

// The local test accounts. The script refuses a production or remote database.
const credentials = process.env.QA_CREDENTIALS_PATH || join(repo, '.project/local/qa-credentials.json');
if (!args.includes('--no-seed')) {
  const seeded = run('npx', ['ts-node', '--transpile-only', 'prisma/scripts/seed-qa-identities.ts'], { cwd: api, env: { ...env, QA_CREDENTIALS_PATH: credentials } });
  if (seeded.status !== 0) stop('The test accounts were not prepared, so nothing was run.');
}
if (!existsSync(credentials)) stop(`No test accounts at ${credentials}. Run again without --no-seed.`);

// Maestro reads variables that start with MAESTRO_ by itself, which keeps passwords off the command line.
for (const { key, email, password } of JSON.parse(readFileSync(credentials, 'utf8')).identities) {
  const name = key.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
  env[`MAESTRO_${name}_EMAIL`] = email;
  env[`MAESTRO_${name}_PASSWORD`] = password;
}
const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
// New for every run, so records of an earlier run are never mistaken for this one's.
env.MAESTRO_RUN = Date.now().toString(36).slice(-7);
env.MAESTRO_START = day(60);
env.MAESTRO_END = day(70);

const results = join(repo, '.project/local/e2e', `${target}-${env.MAESTRO_RUN}`);
mkdirSync(results, { recursive: true });
const device = option('--device');
const tags = option('--tags');
const done = run('maestro', [
  '--platform', target, ...(device ? ['--device', device] : []),
  'test', '--config', 'config.yaml', ...(tags ? ['--include-tags', tags] : []),
  '--format', 'JUNIT', '--output', join(results, 'report.xml'), '--test-output-dir', results, ...flows,
]);
console.log(`\nReport and screenshots: ${results}`);
process.exit(done.status ?? 1);
