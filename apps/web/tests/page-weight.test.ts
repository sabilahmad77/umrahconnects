import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const sources = ['app', 'components'].flatMap((dir) =>
  (readdirSync(join(root, dir), { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => join(dir, f)));

describe('what a phone has to download', () => {
  it('loads the chart library after the page, from one place', () => {
    const users = sources.filter((f) => /from 'recharts'/.test(readFileSync(join(root, f), 'utf8')));
    expect(users).toEqual([join('components', 'charts', 'drawings.tsx')]);
    const direct = sources.filter((f) => /^import (?!type).*charts\/drawings|^import (?!type).*'\.\/drawings'/m.test(readFileSync(join(root, f), 'utf8')));
    expect(direct).toEqual([]);
  });

  it('shows small images, not the full-size artwork', () => {
    for (const file of sources) {
      for (const [, src] of readFileSync(join(root, file), 'utf8').matchAll(/<img src="(\/[^"]+)"/g)) {
        expect(statSync(join(root, 'public', src)).size, `${src} in ${file}`).toBeLessThan(50_000);
      }
    }
  });

  it('does not fetch the Arabic font files on every page', () => {
    expect(readFileSync(join(root, 'app/layout.tsx'), 'utf8')).toMatch(/--font-arabic',\n\s*preload: false/);
  });
});
