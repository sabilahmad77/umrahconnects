/**
 * Drives an iPhone simulator through the XCUITest in tools/mobile-device-runner/ios, which needs only Xcode.
 * The two talk through files: cmd.txt holds steps for the test, out.txt its answer.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const FIELDS = ['textField', 'secureTextField', 'textView'];

/** The elements in the driver's answer to "tree": one JSON object per line. */
export function parseTree(answer) {
  return answer.split('\n').filter((line) => line.startsWith('{')).map((line) => {
    const n = JSON.parse(line);
    return {
      id: n.id, text: n.label, value: n.value, box: [n.x, n.y, n.x + n.w, n.y + n.h],
      field: FIELDS.includes(n.type), keyboard: n.type === 'keyboard', depth: n.depth,
    };
  });
}

export async function iosDriver(device, folder) {
  const drv = join(folder, 'iosdrv');
  const file = (name) => join(drv, name);
  if (!existsSync(join(drv, 'dd'))) throw new Error(`The iPhone test driver is not built in ${drv}. See tools/mobile-device-runner/README.md.`);
  const booted = JSON.parse(spawnSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8' }).stdout || '{"devices":{}}');
  const ready = Object.values(booted.devices).flat().map((d) => d.udid);
  if (device ? !ready.includes(device) : ready.length !== 1) {
    throw new Error(`${ready.length ? `Running: ${ready.join(', ')}. ` : 'No iPhone simulator is running. '}Start one, and name it with --device when there are several.`);
  }
  const udid = device ?? ready[0];

  const ask = async (...steps) => {
    rmSync(file('out.txt'), { force: true });
    writeFileSync(file('cmd.tmp'), `${steps.join('\n')}\n`);
    renameSync(file('cmd.tmp'), file('cmd.txt'));
    const end = Date.now() + 180_000;
    while (!existsSync(file('out.txt'))) {
      if (Date.now() > end) throw new Error('The iPhone test driver does not answer. See .local/logs/iosdrv.log.');
      await pause(50);
    }
    const answer = readFileSync(file('out.txt'), 'utf8');
    const problem = answer.match(/^(FAIL|unknown) .*$/m);
    if (problem) throw new Error(`The iPhone test driver: ${problem[0]}`);
    return answer;
  };

  // A driver left from an earlier run may belong to another simulator, or have stopped by itself after an idle hour.
  if (existsSync(file('ready'))) {
    writeFileSync(file('cmd.txt'), 'quit\n');
    await pause(3_000);
    rmSync(file('cmd.txt'), { force: true });
  }
  spawnSync('sh', [join(folder, 'ios.sh'), 'start'], { stdio: 'inherit', env: { ...process.env, UDID: udid } });
  if (!existsSync(file('ready'))) throw new Error('The iPhone test driver did not start. See .local/logs/iosdrv.log.');
  const [width, height] = (await ask('size')).match(/size (\d+) (\d+)/).slice(1).map(Number);

  return {
    // A tap in the top strip goes to the status bar, not to the app.
    size: { width, height, top: 62 },
    // Every step fails once the app has closed by itself.
    check: () => ask('size'),
    tree: async () => parseTree(await ask('tree')),
    tapAt: (x, y) => ask(`at:${x},${y}`),
    type: (text) => ask(`type:${text}`),
    key: () => ask('ret'),
    erase: (count) => ask(`erase:${count}`),
    swipe: (from, to) => ask(`swipe:${[...from, ...to].map(Math.round).join(',')}`),
    async launch({ clear }) {
      if (clear) {
        // The sign-in is kept in the Keychain, which outlives the app's own data.
        spawnSync('xcrun', ['simctl', 'terminate', udid, 'com.umrahconnects.mobile'], { stdio: 'ignore' });
        if (spawnSync('xcrun', ['simctl', 'keychain', udid, 'reset'], { stdio: 'ignore' }).status !== 0) throw new Error('The simulator Keychain could not be cleared.');
      }
      const opened = spawnSync('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, 'com.umrahconnects.mobile'], { encoding: 'utf8' });
      if (opened.status !== 0) throw new Error(`The app could not be opened: ${opened.stderr.trim()}`);
      await ask('launched');
    },
    async screenshot(target) {
      await ask('shot:e2e');
      copyFileSync(join(folder, 'shots/ios-e2e.png'), target);
    },
    async close() { writeFileSync(file('cmd.txt'), 'quit\n'); },
  };
}
