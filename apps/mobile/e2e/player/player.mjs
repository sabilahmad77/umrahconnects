/**
 * Plays the flow files through a driver, so a computer without Maestro can run the same steps. It knows only the
 * commands the flows use, with Maestro's meaning, and refuses any other.
 *
 * A driver offers: size, tree(), tapAt(x, y), type(text), key('Enter'), erase(count), swipe(from, to, ms),
 * launch({ clear }), screenshot(file), check(). check() and tree() throw when the app has closed since launch(), so that
 * a crash never passes for a fresh start. tree() lists what is on the screen from back to front:
 * { id, text, box: [left, top, right, bottom], field, keyboard, depth }, each parent before its children.
 */
import { dirname, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { readFlow } from './flow-file.mjs';

const COMMANDS = ['runFlow', 'tapOn', 'extendedWaitUntil', 'scrollUntilVisible', 'inputText', 'assertVisible', 'pressKey',
  'assertNotVisible', 'eraseText', 'waitForAnimationToEnd', 'launchApp', 'swipe', 'repeat'];
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** Replaces ${...}. Text that is only one expression keeps its type, so conditions stay true or false. */
export function fill(value, env) {
  if (typeof value !== 'string') return value;
  const run = (code) => runInNewContext(code, { ...env });
  const whole = value.match(/^\$\{([^}]*)\}$/);
  return whole ? run(whole[1]) : value.replace(/\$\{([^}]*)\}/g, (_, code) => String(run(code)));
}

const matches = (pattern, text) => {
  if (!text) return false;
  if (text === pattern) return true;
  try { return new RegExp(`^(?:${pattern})$`, 'is').test(text); } catch { return false; }
};
const middle = ([left, top, right, bottom]) => [(left + right) / 2, (top + bottom) / 2];

/** The elements a selector means. A container that only repeats its child's wording gives way to the child. */
export function select(nodes, selector, env, size) {
  const wanted = typeof selector === 'object' ? selector : { text: selector };
  const id = wanted.id === undefined ? undefined : String(fill(wanted.id, env));
  const text = wanted.text === undefined ? undefined : String(fill(wanted.text, env));
  const fits = nodes.map((n) => {
    const [x, y] = middle(n.box);
    return !n.keyboard && n.box[2] > n.box[0] && n.box[3] > n.box[1] && x >= 0 && x <= size.width && y >= 0 && y <= size.height
      && (id === undefined || matches(id, n.id)) && (text === undefined || matches(text, n.text) || matches(text, n.value));
  });
  let found = nodes.filter((n, i) => {
    if (!fits[i]) return false;
    for (let j = i + 1; j < nodes.length && nodes[j].depth > n.depth; j += 1) if (fits[j]) return false;
    return true;
  });
  if (wanted.below !== undefined) {
    const [other] = select(nodes, wanted.below, env, size);
    found = other ? found.filter((n) => n.box[1] > other.box[1]) : [];
  }
  if (wanted.below !== undefined || wanted.index !== undefined) found.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  return wanted.index === undefined ? found : found.slice(wanted.index, wanted.index + 1);
}

const show = (selector, env) => {
  if (typeof selector !== 'object') return `"${fill(selector, env)}"`;
  return Object.entries(selector).map(([k, v]) => `${k} ${typeof v === 'object' ? show(v, env) : fill(v, env)}`).join(', ');
};

export async function playFlow(file, driver, startEnv, log = () => {}) {
  const { size } = driver;
  const seen = async (selector, env) => select(await driver.tree(), selector, env, size);
  /** Waits for an element (or for its absence) and returns it. */
  const until = async (selector, env, timeout, absent = false) => {
    const end = Date.now() + timeout;
    for (;;) {
      const found = await seen(selector, env);
      if (absent ? !found.length : found.length) return found[0] ?? true;
      if (Date.now() >= end) return null;
      await pause(300);
    }
  };
  const need = async (selector, env, timeout, absent) => {
    const found = await until(selector, env, timeout, absent);
    if (!found) throw new Error(`${absent ? 'Still on the screen' : 'Not on the screen'}: ${show(selector, env)}`);
    return found;
  };
  /** The part of the screen that the status bar, a pinned header and the keyboard leave free. */
  const freeBand = (nodes) => {
    const header = nodes.filter((n) => ['sheet-close', 'header-back'].includes(n.id) && n.box[1] >= 0 && n.box[3] < size.height / 3);
    const keyboard = nodes.filter((n) => n.keyboard).map((n) => n.box[1]);
    return [Math.max(size.top ?? 0, ...header.map((n) => n.box[3])), Math.min(size.height, ...keyboard)];
  };

  const commands = {
    async launchApp(options) {
      await driver.launch({ clear: options?.clearState === true });
    },
    async tapOn(selector, env) {
      const { optional, ...target } = typeof selector === 'object' ? selector : { text: selector };
      let found = await until(target, env, optional ? 2_000 : 17_000);
      if (!found && optional) return;
      if (!found) throw new Error(`Nothing to tap: ${show(target, env)}`);
      // Wait until it stops moving, or the tap lands where it was.
      for (let i = 0; i < 10; i += 1) {
        await pause(200);
        const [now] = await seen(target, env);
        if (!now) break;
        const still = now.box.every((v, k) => Math.abs(v - found.box[k]) < 2);
        found = now;
        if (still) break;
      }
      const [x, y] = middle(found.box);
      // At the end of a field, so that typing continues its text and erasing removes it.
      await driver.tapAt(found.field ? found.box[2] - Math.min(12, (found.box[2] - found.box[0]) / 4) * (size.scale ?? 1) : x, y);
      await pause(500);
    },
    async inputText(text, env) { await driver.type(String(fill(text, env))); },
    async eraseText(count) { await driver.erase(count); },
    async pressKey(key) {
      if (key !== 'Enter') throw new Error(`The key "${key}" is not supported.`);
      await driver.key(key);
      await pause(500);
    },
    async assertVisible(selector, env) { await need(selector, env, 7_000); },
    async assertNotVisible(selector, env) { await need(selector, env, 7_000, true); },
    async extendedWaitUntil({ visible, notVisible, timeout }, env) {
      await need(visible ?? notVisible, env, timeout, visible === undefined);
    },
    async waitForAnimationToEnd(options) {
      const end = Date.now() + (options?.timeout ?? 5_000);
      let last = '';
      while (Date.now() < end) {
        const now = JSON.stringify(await driver.tree());
        if (now === last) return;
        last = now;
        await pause(300);
      }
    },
    async swipe({ start, end, duration }) {
      const point = (text) => text.split(',').map((part, i) => (parseFloat(part) / 100) * (i ? size.height : size.width));
      await driver.swipe(point(start), point(end), duration ?? 400);
      await pause(500);
    },
    async scrollUntilVisible({ element, direction = 'DOWN', timeout = 20_000 }, env) {
      const end = Date.now() + timeout;
      for (;;) {
        const nodes = await driver.tree();
        const [top, bottom] = freeBand(nodes);
        const [found] = select(nodes, element, env, size);
        const tall = found && found.box[3] - found.box[1] > (bottom - top) * 0.8;
        const safe = size.top ?? 0;
        const inHeader = found && top > safe && found.box[1] >= safe && found.box[1] < (safe + top) / 2;
        if (found && (tall || inHeader || (found.box[1] >= top && found.box[3] <= bottom))) return;
        if (Date.now() >= end) throw new Error(`Not found by scrolling: ${show(element, env)}`);
        // Something already scrolled past the top has to come back down.
        const down = found ? found.box[1] >= top : direction === 'DOWN';
        const x = size.width * 0.93;
        const near = top + (bottom - top) * 0.35;
        const far = top + (bottom - top) * 0.75;
        await driver.swipe([x, down ? far : near], [x, down ? near : far], 400);
        await pause(400);
      }
    },
    async repeat({ times, while: condition, commands: inner }, env, here) {
      for (let i = 0; i < times && (!condition || await holds(condition, env)); i += 1) await steps(inner, env, here);
    },
    async runFlow(options, env, here) {
      const { file: name, env: extra = {}, when, commands: inner } = typeof options === 'object' ? options : { file: options };
      if (when && !(await holds(when, env))) return;
      if (inner) return steps(inner, env, here);
      const target = resolve(dirname(here), name);
      const flow = readFlow(target);
      const filled = Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, fill(v, env)]));
      await steps(flow.steps, { ...env, ...filled }, target);
    },
  };
  const holds = async (condition, env) => {
    if ('true' in condition && fill(condition.true, env) !== true) return false;
    return condition.visible === undefined || !!(await until(condition.visible, env, 2_000));
  };
  const steps = async (list, env, here) => {
    for (const step of list) {
      const [name, options] = typeof step === 'object' ? Object.entries(step)[0] : [step];
      if (!COMMANDS.includes(name)) throw new Error(`${here}: the command "${name}" is not supported.`);
      log(`${name} ${JSON.stringify(options ?? '')}`);
      await commands[name](options, env, here);
    }
  };

  const flow = readFlow(file);
  const env = { ...startEnv };
  for (const [k, v] of Object.entries(flow.settings.env ?? {})) env[k] = fill(v, env);
  await steps(flow.steps, env, file);
  // The last steps may only have looked for something that a closed app does not show either.
  await driver.check?.();
}

/** Everything wrong with a flow that shows without a device: unreadable files, unknown commands, missing shared steps. */
export function checkFlow(file) {
  const problems = [];
  const visit = (list, here) => {
    for (const step of list) {
      const [name, options] = typeof step === 'object' ? Object.entries(step)[0] : [step];
      if (!COMMANDS.includes(name)) problems.push(`${here}: the command "${name}" is not supported.`);
      if (typeof step === 'object' && Object.keys(step).length !== 1) problems.push(`${here}: "${name}" is not indented below its command.`);
      if (options?.commands) visit(options.commands, here);
      const next = name === 'runFlow' ? options.file ?? (typeof options === 'string' ? options : null) : null;
      if (!next) continue;
      const target = resolve(dirname(here), next);
      try { readFlow(target); } catch (e) { problems.push(`${here}: ${e.message}`); }
    }
  };
  try { visit(readFlow(file).steps, file); } catch (e) { problems.push(e.message); }
  return problems;
}
