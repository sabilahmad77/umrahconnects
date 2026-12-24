/** Drives an Android emulator or phone with adb, which comes with Android Studio's SDK. */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const APP = 'com.umrahconnects.mobile';
const DUMP = '/sdcard/umrah-e2e.xml';
const run = promisify(execFile);
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const unescapeXml = (text) => text.replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, code) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
  .replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]);

/** The elements in what `uiautomator dump` wrote, from back to front. */
export function parseDump(xml) {
  const nodes = [];
  let depth = 0;
  for (const [tag] of xml.matchAll(/<node\b[^>]*>|<\/node>/g)) {
    if (tag === '</node>') { depth -= 1; continue; }
    // A text that contains double quotes is written between single quotes.
    const a = Object.fromEntries([...tag.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)].map(([, name, value, quoted]) => [name, unescapeXml(value ?? quoted)]));
    nodes.push({
      id: (a['resource-id'] ?? '').replace(/^.*:id\//, ''),
      text: a['content-desc'] || a.text || '',
      value: a.text ?? '',
      box: (a.bounds?.match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number),
      field: a.class === 'android.widget.EditText',
      depth,
    });
    if (!tag.endsWith('/>')) depth += 1;
  }
  return nodes;
}

/** Where the keyboard is, from `dumpsys window InputMethod`. It is not in the screen dump, and a swipe over it types. */
export function parseKeyboard(text) {
  const area = /Surface: shown=true/.test(text) && text.match(/touchable region=SkRegion\(\((\d+),(\d+),(\d+),(\d+)\)/);
  return area ? [{ id: '', text: '', value: '', box: area.slice(1).map(Number), field: false, depth: 0, keyboard: true }] : [];
}

/** Quotes text for `adb shell input text`, which reads %s as a space and passes the rest through a shell. */
export const inputText = (text) => `'${text.replace(/'/g, "'\\''").replace(/ /g, '%s')}'`;

export async function androidDriver(device) {
  const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk')]
    .filter(Boolean).map((folder) => join(folder, 'platform-tools/adb')).find((file) => existsSync(file));
  const adb = sdk ?? 'adb';
  const listed = spawnSync(adb, ['devices'], { encoding: 'utf8' });
  if (listed.status !== 0) throw new Error('adb was not found. Install the Android SDK platform tools, or set ANDROID_HOME.');
  const ready = [...listed.stdout.matchAll(/^(\S+)\tdevice$/gm)].map(([, id]) => id);
  if (device ? !ready.includes(device) : ready.length !== 1) {
    throw new Error(`${ready.length ? `Running: ${ready.join(', ')}. ` : 'No Android device is running. '}Start one, and name it with --device when there are several.`);
  }
  const call = (args, options = {}) => run(adb, ['-s', device ?? ready[0], ...args], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...options });
  const shell = async (command) => (await call(['shell', command])).stdout;
  const numbers = (text) => text.match(/\d+/g).map(Number);
  const [width, height] = numbers((await shell('wm size')).trim().split('\n').pop().split(':')[1]);
  const [density] = numbers((await shell('wm density')).trim().split('\n').pop().split(':')[1]);

  // Android gives an app a new process number each time it starts, also when the system restarts it after a crash.
  const processId = async () => (await shell(`pidof ${APP} || true`)).trim();
  let started = '';
  const check = async () => {
    if (started && await processId() !== started) throw new Error('The app closed by itself. For a crash, "adb logcat -b crash -d" has the reason.');
  };

  return {
    check,
    size: { width, height, scale: density / 160 },
    async tree() {
      // The dump waits for a quiet screen and gives up while something is animating.
      for (let i = 0; i < 6; i += 1) {
        const xml = await shell(`rm -f ${DUMP}; uiautomator dump ${DUMP} >/dev/null 2>&1; cat ${DUMP} 2>/dev/null || true`).catch(() => '');
        await check();
        if (xml.includes('<node')) return [...parseDump(xml), ...parseKeyboard(await shell('dumpsys window InputMethod').catch(() => ''))];
        await pause(700);
      }
      return [];
    },
    tapAt: (x, y) => shell(`input tap ${Math.round(x)} ${Math.round(y)}`),
    type: (text) => shell(`input text ${inputText(text)}`),
    key: () => shell('input keyevent KEYCODE_ENTER'),
    erase: (count) => shell(`input keyevent KEYCODE_MOVE_END; input keyevent ${Array(count).fill('KEYCODE_DEL').join(' ')}`),
    swipe: (from, to, ms) => shell(`input swipe ${[...from, ...to].map(Math.round).join(' ')} ${ms}`),
    async launch({ clear }) {
      started = '';
      await shell(clear ? `pm clear ${APP}` : `am force-stop ${APP}`);
      // Asked on the first start otherwise, over the sign-in screen. Older versions do not know it.
      if (clear) await shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS 2>/dev/null || true`);
      await shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`);
      for (let i = 0; i < 30 && !started; i += 1) {
        await pause(1_000);
        started = await processId();
      }
      if (!started) throw new Error('The app did not start. Is it installed?');
      await pause(1_000);
    },
    async screenshot(file) {
      writeFileSync(file, (await call(['exec-out', 'screencap', '-p'], { encoding: 'buffer' })).stdout);
    },
    close: async () => {},
  };
}
