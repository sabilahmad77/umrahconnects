/**
 * Runs the device tests in e2e/flows on an Android emulator or an iPhone simulator.
 *
 *   npm run e2e -- android            every flow
 *   npm run e2e -- ios --tags smoke   only the short set
 *   npm run e2e -- ios --only 09      only flows whose file name contains "09"
 *   npm run e2e -- android --no-seed  keep the test accounts as they are
 *   npm run e2e -- android --maestro  run them with Maestro instead of the player in e2e/player
 *   npm run e2e:check                 checks that the flows are well formed, without a device
 *
 * See e2e/README.md for what must be running first.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { androidDriver } from './player/android.mjs';
import { readFlow } from './player/flow-file.mjs';
import { iosDriver } from './player/ios.mjs';
import { checkFlow, playFlow } from './player/player.mjs';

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
const maestro = args.includes('--maestro');
if (maestro && run('maestro', ['--version'], { stdio: 'ignore' }).status !== 0) stop('Maestro was not found. See e2e/README.md, "Install Maestro".');

const only = option('--only');
const flows = readdirSync(join(here, 'flows')).filter((f) => f.endsWith('.yaml') && (!only || f.includes(only))).sort().map((f) => join('flows', f));
if (!flows.length) stop(`No flow has "${only}" in its file name.`);

if (target === 'check') {
  const steps = readdirSync(join(here, 'steps')).map((f) => join('steps', f));
  const problems = [...steps, ...flows].flatMap((f) => (maestro
    ? (run('maestro', ['check-syntax', f]).status === 0 ? [] : [`${f}: refused by Maestro.`])
    : checkFlow(join(here, f))));
  console.log(problems.length ? problems.join('\n') : `${flows.length} flows and ${steps.length} shared steps are well formed.`);
  process.exit(problems.length ? 1 : 0);
}

// The local test accounts. The script refuses a production or remote database.
const credentials = process.env.QA_CREDENTIALS_PATH || join(repo, '.project/local/qa-credentials.json');
if (!args.includes('--no-seed')) {
  const seeded = run('npx', ['ts-node', '--transpile-only', 'prisma/scripts/seed-qa-identities.ts'], { cwd: api, env: { ...env, QA_CREDENTIALS_PATH: credentials } });
  if (seeded.status !== 0) stop('The test accounts were not prepared, so nothing was run.');
  const linked = run('npx', ['ts-node', '--transpile-only', 'prisma/scripts/link-qa-traveler.ts'], { cwd: api });
  if (linked.status !== 0) stop('The test traveler was not linked to their record, so nothing was run.');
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
if (maestro) {
  const done = run('maestro', [
    '--platform', target, ...(device ? ['--device', device] : []),
    'test', '--config', 'config.yaml', ...(tags ? ['--include-tags', tags] : []),
    '--format', 'JUNIT', '--output', join(results, 'report.xml'), '--test-output-dir', results, ...flows,
  ]);
  console.log(`\nReport and screenshots: ${results}`);
  process.exit(done.status ?? 1);
}

const wanted = tags?.split(',');
const chosen = flows.filter((f) => !wanted || readFlow(join(here, f)).settings.tags?.some((tag) => wanted.includes(tag)));
if (!chosen.length) stop(`No flow has the tag "${tags}".`);
const driver = await (target === 'android' ? androidDriver(device) : iosDriver(device, process.env.E2E_IOS_FOLDER || join(repo, '.local')))
  .catch((e) => stop(e.message));
const report = [];
for (const flow of chosen) {
  const name = flow.replace(/^.*[\\/]|\.yaml$/g, '');
  const started = Date.now();
  // Typed passwords appear in the steps only by their variable name.
  const done = [];
  let problem = null;
  try { await playFlow(join(here, flow), driver, env, (step) => done.push(step)); } catch (e) { problem = e.message; }
  const line = `${problem ? 'FAIL' : 'PASS'}  ${name}  ${Math.round((Date.now() - started) / 1000)} s${problem ? `\n      ${problem}` : ''}`;
  console.log(line);
  report.push(line);
  if (problem) {
    await driver.screenshot(join(results, `${name}.png`)).catch(() => {});
    const screen = await driver.tree().catch(() => []);
    writeFileSync(join(results, `${name}.txt`), [`${problem}\n`, 'Steps up to the failure:', ...done, '\nOn the screen:',
      ...screen.filter((n) => n.id || n.text).map((n) => `${n.id || '-'}  ${n.text}  [${n.box.map(Math.round).join(', ')}]`)].join('\n'));
  }
}
await driver.close();
const failed = report.filter((line) => line.startsWith('FAIL')).length;
report.push(`\n${report.length - failed} passed, ${failed} failed on ${target}.`);
console.log(report.at(-1));
writeFileSync(join(results, 'report.txt'), `${report.join('\n')}\n`);
console.log(`Report and screenshots: ${results}`);
process.exit(failed ? 1 : 0);
