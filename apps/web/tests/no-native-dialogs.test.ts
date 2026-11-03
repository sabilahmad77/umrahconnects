import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Product screens confirm through the app's ConfirmDialog (`useConfirm` in
 * components/ui/confirm-dialog.tsx), never the browser's blocking, unstyled
 * window.confirm / alert / prompt — those ignore the app's focus handling and
 * cannot be themed, translated or tested.
 */
const ROOT = join(__dirname, '..');
const NATIVE = /(?:window\.|[^.\w])(confirm|alert|prompt)\(/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|jsx?)$/.test(name) ? [path] : [];
  });
}

describe('native browser dialogs', () => {
  it('are not used by production code', () => {
    const offenders = ['app', 'components', 'hooks', 'lib']
      .flatMap((dir) => sources(join(ROOT, dir)))
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .map((line, i) => ({ line: line.trim(), at: `${relative(ROOT, file)}:${i + 1}` }))
          .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*') && NATIVE.test(line))
          .map(({ at }) => at),
      );
    expect(offenders).toEqual([]);
  });
});
