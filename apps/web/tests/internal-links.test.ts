import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? files(full) : [full];
  });
}

const appFiles = files(path.join(ROOT, 'app'));
const routes = appFiles
  .filter((file) => file.endsWith(`${path.sep}page.tsx`))
  .map((file) => path.relative(path.join(ROOT, 'app'), path.dirname(file)).split(path.sep))
  .map((segments) => segments.filter((s) => s && !/^\(.*\)$/.test(s)))
  .map((segments) => new RegExp(`^/${segments.map((s) => (s.startsWith('[') ? '[^/]+' : s)).join('/')}$`));

describe('internal links', () => {
  it('every literal link opens a page that exists', () => {
    const broken: string[] = [];
    for (const file of [...appFiles, ...files(path.join(ROOT, 'components'))].filter((f) => f.endsWith('.tsx'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/href(?:=|:\s*)["'](\/[^"'?#]*)/g)) {
        const target = match[1].replace(/(.)\/$/, '$1');
        if (!routes.some((route) => route.test(target))) broken.push(`${path.relative(ROOT, file)} → ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
