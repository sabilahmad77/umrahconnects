import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error: the player is plain JavaScript, so that it runs without a build step
import { androidDriver, inputText, parseDump, parseKeyboard } from '../e2e/player/android.mjs';
// @ts-expect-error: as above
import { parseYaml } from '../e2e/player/flow-file.mjs';
// @ts-expect-error: as above
import { parseTree } from '../e2e/player/ios.mjs';
// @ts-expect-error: as above
import { checkFlow, fill, playFlow, select } from '../e2e/player/player.mjs';

const size = { width: 400, height: 800 };
const node = (over: object) => ({ id: '', text: '', value: '', box: [0, 100, 100, 140], field: false, depth: 0, ...over });

test('every flow and shared step is well formed', () => {
  for (const folder of ['flows', 'steps']) {
    const at = join(import.meta.dirname, '../e2e', folder);
    for (const file of readdirSync(at)) assert.deepEqual(checkFlow(join(at, file)), [], file);
  }
});

test('flow files keep quoted text as text', () => {
  assert.deepEqual(parseYaml('- tapOn:\n    id: a # why\n- inputText: "300"\n- back\nx: 1'.replace('\nx: 1', '')), [{ tapOn: { id: 'a' } }, { inputText: '300' }, 'back']);
  assert.deepEqual(parseYaml('tags:\n  - x\nn: 5\nyes: true'), { tags: ['x'], n: 5, yes: true });
  assert.throws(() => parseYaml('a: [1, 2]'));
  assert.throws(() => parseYaml('a: 1\na: 2'));
});

test('expressions see only what was given, and conditions stay true or false', () => {
  assert.equal(fill('.*${NAME}.*', { NAME: 'Omar' }), '.*Omar.*');
  assert.equal(fill("${typeof CLEAR !== 'undefined' && CLEAR === 'yes'}", {}), false);
  assert.equal(fill("${typeof CLEAR !== 'undefined' && CLEAR === 'yes'}", { CLEAR: 'yes' }), true);
});

test('a selector matches the whole text, the innermost element and only what is on the screen', () => {
  const nodes = [
    node({ id: 'row', text: 'Sign out', box: [0, 500, 400, 550] }), node({ text: 'Sign out', box: [10, 510, 90, 540], depth: 1 }),
    node({ text: 'Are you sure?', box: [0, 200, 100, 220] }), node({ text: 'Sign out', box: [0, 300, 100, 340] }),
    node({ text: 'Sign out', box: [0, 900, 100, 940] }),
  ];
  assert.equal(select(nodes, 'Sign out', {}, size).length, 2);
  assert.deepEqual(select(nodes, { text: 'Sign out', below: { text: 'Are you.*' }, index: 0 }, {}, size)[0].box, [0, 300, 100, 340]);
  assert.equal(select(nodes, 'Sign', {}, size).length, 0);
  assert.equal(select(nodes, { id: 'row' }, {}, size).length, 1);
  assert.equal(select(nodes, { text: 'Sign out', below: { id: 'missing' } }, {}, size).length, 0);
});

test('reads an Android screen dump', () => {
  const nodes = parseDump('<hierarchy><node resource-id="android:id/button1" text="It&apos;s &amp; OK" class="android.widget.Button" bounds="[0,10][20,30]"><node resource-id="field-notes" text="a" class="android.widget.EditText" bounds="[1,2][3,4]" /></node><node text="" content-desc="Close" bounds="[0,0][5,5]" /></hierarchy>');
  assert.deepEqual(nodes.map((n: any) => [n.id, n.text, n.field, n.depth]), [['button1', "It's & OK", false, 0], ['field-notes', 'a', true, 1], ['', 'Close', false, 0]]);
  assert.deepEqual(nodes[0].box, [0, 10, 20, 30]);
  assert.equal(parseDump(`<node text='Show "Price on request".' bounds="[0,0][5,5]" />`)[0].text, 'Show "Price on request".');
  assert.equal(inputText("it's a $test"), "'it'\\''s%sa%s$test'");
});

test('knows where the Android keyboard is, and that a hidden one is nowhere', () => {
  const dump = (shown: boolean) => `touchable region=SkRegion((0,1517,1080,2400))\n  Surface: shown=${shown}      mDrawState=HAS_DRAWN`;
  assert.deepEqual(parseKeyboard(dump(true)).map((n: any) => [n.keyboard, n.box]), [[true, [0, 1517, 1080, 2400]]]);
  assert.deepEqual([parseKeyboard(dump(false)), parseKeyboard('')], [[], []]);
});

test('reads an iPhone screen', () => {
  const [n] = parseTree('{"id":"login-email","label":"Email","value":"","type":"textField","x":1,"y":2,"w":10,"h":20,"depth":3}\n');
  assert.deepEqual([n.id, n.field, n.box, n.depth], ['login-email', true, [1, 2, 11, 22], 3]);
});

test('a flow fails when the Android app closes or restarts by itself, not when the flow restarts it', async () => {
  const sdk = mkdtempSync(join(tmpdir(), 'sdk-'));
  const before = process.env.ANDROID_HOME;
  try {
    // A stand-in for adb: the app's process number is in the file "pid", and each start by the player adds one to "starts".
    mkdirSync(join(sdk, 'platform-tools'));
    const adb = join(sdk, 'platform-tools/adb');
    writeFileSync(adb, `#!/bin/sh
cd '${sdk}'
case "$*" in
  devices) printf 'List\\nemulator-1\\tdevice\\n';;
  *"wm size"*) echo 'Physical size: 400x800';;
  *"wm density"*) echo 'Physical density: 160';;
  *monkey*) echo x >> starts; echo "10$(wc -l < starts | tr -d ' ')" > pid;;
  *force-stop*) : > pid;;
  *pidof*) cat pid;;
  *"input tap"*) cat after-tap > pid;;
  *uiautomator*) echo '<node text="Home" bounds="[0,0][90,40]" />';;
esac
`);
    chmodSync(adb, 0o755);
    process.env.ANDROID_HOME = sdk;
    const play = async (afterTap: string, last: string) => {
      rmSync(join(sdk, 'starts'), { force: true });
      writeFileSync(join(sdk, 'after-tap'), afterTap);
      const flow = join(sdk, 'flow.yaml');
      writeFileSync(flow, `appId: x\n---\n- launchApp:\n    stopApp: true\n- launchApp:\n    stopApp: true\n- tapOn: "Home"\n${last}`);
      await playFlow(flow, await androidDriver(), {});
    };
    await play('102', '- assertVisible: "Home"\n');
    await assert.rejects(play('', '- assertNotVisible: "Trips"\n'), /closed by itself/);
    await assert.rejects(play('555', '- assertVisible: "Home"\n'), /closed by itself/);
    await assert.rejects(play('555', ''), /closed by itself/);
  } finally {
    if (before === undefined) delete process.env.ANDROID_HOME; else process.env.ANDROID_HOME = before;
    rmSync(sdk, { recursive: true });
  }
});
