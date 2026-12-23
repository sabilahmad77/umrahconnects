import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error: the player is plain JavaScript, so that it runs without a build step
import { inputText, parseDump } from '../e2e/player/android.mjs';
// @ts-expect-error: as above
import { parseYaml } from '../e2e/player/flow-file.mjs';
// @ts-expect-error: as above
import { parseTree } from '../e2e/player/ios.mjs';
// @ts-expect-error: as above
import { checkFlow, fill, select } from '../e2e/player/player.mjs';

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
  assert.equal(inputText("it's a $test"), "'it'\\''s%sa%s$test'");
});

test('reads an iPhone screen', () => {
  const [n] = parseTree('{"id":"login-email","label":"Email","value":"","type":"textField","x":1,"y":2,"w":10,"h":20,"depth":3}\n');
  assert.deepEqual([n.id, n.field, n.box, n.depth], ['login-email', true, [1, 2, 11, 22], 3]);
});
